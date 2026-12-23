import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { AlertTriangle, Camera, Check, RefreshCw, ScanLine, X } from 'lucide-react';

import { api } from '../api.js';
import { parseLoc } from '../lib/qr.js';
import { useI18n } from '../lib/i18n.jsx';

/** Khung hình gửi cho bộ giải mã: đủ nét để đọc ô nhỏ mà vẫn giải mã nhanh. */
const MAX_SIDE = 640;
/** Giãn cách giữa hai lần thử giải mã — 8 lần/giây là đủ, không nóng máy. */
const TICK_MS = 120;

/**
 * Quét mã QR dán trên ô kệ rồi trả về danh sách ô.
 *
 * Quét được NHIỀU ô trong một lần: mỗi mã đọc xong bấm "Thêm ô, quét tiếp" là ô đó
 * vào danh sách và máy ảnh bật lại ngay, quét tiếp ô thứ hai, thứ ba… Hàng nhiều
 * thì chia một PO ra 2–3 ô, khỏi phải mở lại hộp quét từ đầu cho từng ô.
 *
 * Đọc được cả hai kiểu mã đã in: đường dẫn `…/?o=GIF3-A1-1-1` (camera điện thoại mở được)
 * và chữ `SWH:GIF3-A1-1-1` (bản in cũ).
 *
 * Trình duyệt chỉ cho dùng máy ảnh khi trang chạy HTTPS hoặc localhost; chạy http trong
 * mạng nội bộ thì máy ảnh bị chặn, khi đó vẫn chụp ảnh hoặc nhập tay mã ô để dùng tiếp.
 */
export default function ScanQrModal({ onClose, onPick }) {
  const { t } = useI18n();
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(0);
  const stopRef = useRef(false);
  /** Đang bận kiểm tra / đã ra kết quả thì thôi không giải mã nữa. */
  const busyRef = useRef(false);

  const [phase, setPhase] = useState('starting'); // starting | live | blocked | found
  const [hint, setHint] = useState('');
  const [info, setInfo] = useState(null);
  const [manual, setManual] = useState('');
  const [checking, setChecking] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  /** Các ô đã chốt trong lần quét này, giữ đúng thứ tự quét. */
  const [queue, setQueue] = useState([]);
  const fileRef = useRef(null);
  /** Trang chạy http (mạng nội bộ) thì không xin được máy ảnh trực tiếp. */
  const insecure = typeof window !== 'undefined' && !window.isSecureContext;

  const stopCamera = useCallback(() => {
    stopRef.current = true;
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  /** Hỏi máy chủ xem mã này có thật trong sơ đồ không, kèm số PO đang nằm trên ô. */
  const check = useCallback(async (loc) => {
    setChecking(true);
    setHint('');
    try {
      const result = await api.locInfo(loc);
      setInfo(result);
      setPhase('found');
    } catch (err) {
      setInfo(null);
      /* Trang http thì quay lại đúng màn "chụp ảnh", không bật lại khung camera rỗng. */
      setPhase(insecure ? 'blocked' : 'live');
      setHint(err?.status === 400 ? t('scan.unknown') : (err?.message || t('scan.unknown')));
      busyRef.current = false;
      window.setTimeout(() => { setHint(''); }, 2600);
    } finally {
      setChecking(false);
    }
  }, [insecure, t]);

  /**
   * Đọc mã QR từ một tấm ảnh chụp.
   *
   * Vì sao cần đường này: Chrome/Safari chỉ cho trang https (hoặc localhost) mở máy ảnh,
   * còn app chạy http trong mạng nội bộ. Nhưng ô chọn ảnh thì luôn dùng được — bấm là mở
   * camera điện thoại, chụp xong app tự giải mã ngay trên máy, không gửi ảnh đi đâu.
   */
  const readPhoto = useCallback((event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setPhotoBusy(true);
    setHint('');
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, w, h);
      const pixels = ctx.getImageData(0, 0, w, h);
      /* Ảnh chụp tay có thể ngược sáng nên thử cả mã đảo màu. */
      const hit = jsQR(pixels.data, w, h, { inversionAttempts: 'attemptBoth' });
      URL.revokeObjectURL(url);
      setPhotoBusy(false);
      if (!hit) {
        setHint(t('scan.noCode'));
        return;
      }
      const loc = parseLoc(hit.data);
      if (!loc) {
        setHint(t('scan.unknown'));
        return;
      }
      check(loc);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setPhotoBusy(false);
      setHint(t('scan.noCode'));
    };
    img.src = url;
  }, [check, t]);

  /** Một vòng: chụp khung hình hiện tại rồi thử giải mã. */
  const tick = useCallback(async () => {
    if (stopRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (video && canvas && video.readyState >= 2 && video.videoWidth) {
      const scale = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.round(video.videoWidth * scale);
      const h = Math.round(video.videoHeight * scale);
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, 0, 0, w, h);
      const pixels = ctx.getImageData(0, 0, w, h);
      const hit = jsQR(pixels.data, w, h, { inversionAttempts: 'dontInvert' });
      const loc = hit ? parseLoc(hit.data) : '';
      if (loc) {
        busyRef.current = true;
        video.pause();
        check(loc);
        return;
      }
      if (hit?.data && !loc && !busyRef.current) {
        busyRef.current = true;
        setHint(t('scan.unknown'));
        window.setTimeout(() => { busyRef.current = false; setHint(''); }, 2200);
      }
    }
    rafRef.current = window.setTimeout(tick, TICK_MS);
  }, [check, t]);

  const startCamera = useCallback(async () => {
    stopRef.current = false;
    setPhase('starting');
    setHint('');
    if (!window.isSecureContext) {
      /* Khối vàng ở trên đã giải thích lý do, không lặp lại ở chân hộp. */
      setPhase('blocked');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (stopRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => {});
      }
      setPhase('live');
      busyRef.current = false;
      rafRef.current = window.setTimeout(tick, 300);
    } catch {
      setPhase('blocked');
      setHint(t('scan.denied'));
    }
  }, [t, tick]);

  useEffect(() => {
    startCamera();
    return stopCamera;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /** Quét lại chính ô vừa đọc (mã bị nhầm, hoặc muốn đọc lại cho chắc). */
  const again = () => {
    setInfo(null);
    busyRef.current = false;
    if (insecure || !streamRef.current) {
      setPhase('blocked');
      return;
    }
    videoRef.current?.play?.().catch(() => {});
    setPhase('live');
    rafRef.current = window.setTimeout(tick, 200);
  };

  const submitManual = (event) => {
    event.preventDefault();
    const loc = parseLoc(manual);
    if (!loc) {
      setHint(t('scan.unknown'));
      return;
    }
    check(loc);
  };

  const queued = Boolean(info && queue.some((item) => item.loc === info.loc));
  /** Số ô sẽ dùng nếu bấm hoàn tất ngay: các ô đã thêm + ô đang đọc (nếu chưa thêm). */
  const total = queue.length + (phase === 'found' && info && !queued ? 1 : 0);

  /**
   * Chốt ô đang đọc vào danh sách rồi bật lại máy ảnh để quét ô tiếp theo.
   * Một lần xếp chỉ nằm trong một kho, nên tem của kho khác sẽ thay cả danh sách.
   */
  const addFound = () => {
    if (!info) return;
    if (queued) {
      setHint(t('scan.dup'));
      return;
    }
    setQueue((current) => {
      const otherWh = current.length > 0 && current[0].wh !== info.wh;
      if (otherWh) setHint(t('scan.whSwitch', { wh: info.wh }));
      return otherWh ? [info] : [...current, info];
    });
    again();
  };

  /** Hoàn tất: trả về danh sách ô (kể cả ô đang đọc nếu chưa kịp bấm thêm). */
  const finish = () => {
    const list = [...queue];
    if (phase === 'found' && info && !list.some((item) => item.loc === info.loc)) list.push(info);
    if (!list.length) return;
    stopCamera();
    onPick?.(list.map((item) => item.loc), list);
  };

  return (
    <div className="po-modal-root" role="presentation">
      <div className="po-modal-backdrop" onClick={onClose} />
      <div className="group-modal qscan" role="dialog" aria-modal="true" aria-label={t('scan.title')} data-phase={phase}>
        <div className="group-head">
          <div>
            <h2>{t('scan.title')}</h2>
            <p>{phase === 'blocked' && insecure ? t('scan.photoHint') : t('scan.hint')}</p>
          </div>
          <button type="button" className="btn-icon" onClick={onClose} aria-label={t('scan.close')} title={t('scan.close')}>
            <X size={16} />
          </button>
        </div>

        {/* Danh sách ô đã chốt: hiện ngay dưới tiêu đề để lúc nào cũng biết đang có mấy ô. */}
        {queue.length > 0 && (
          <div className="qscan-queue">
            <em>{t('scan.queued', { n: queue.length })}</em>
            <div className="qscan-qchips">
              {queue.map((item, index) => (
                <span className="qscan-qchip" key={item.loc}>
                  <b>{index + 1}</b>
                  {item.loc}
                  <button
                    type="button"
                    onClick={() => setQueue((current) => current.filter((one) => one.loc !== item.loc))}
                    aria-label={t('scan.clear')}
                    title={t('scan.clear')}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="qscan-body">
          {/* Máy ảnh luôn nằm trong DOM để lúc mở lại không phải xin quyền lần nữa. */}
          <div className="qscan-cam" data-on={phase === 'live' || phase === 'starting'}>
            <video ref={videoRef} playsInline muted autoPlay />
            <canvas ref={canvasRef} />
            {(phase === 'live' || phase === 'starting') && <span className="qscan-frame" aria-hidden="true" />}
            {phase === 'starting' && (
              <span className="qscan-overlay"><Camera size={18} /> {t('scan.starting')}</span>
            )}
            {phase === 'blocked' && (
              <span className="qscan-overlay"><AlertTriangle size={16} /> {hint || t('scan.denied')}</span>
            )}
            {checking && (
              <span className="qscan-overlay is-soft">{t('scan.checking')}</span>
            )}
          </div>

          {phase === 'blocked' && (
            <div className="qscan-phone">
              <strong>{insecure ? t('scan.phoneTitle') : t('scan.denied')}</strong>
              {insecure && <p>{t('scan.phoneHint')}</p>}
              <button
                type="button"
                className="qscan-shot"
                onClick={() => fileRef.current?.click()}
                disabled={photoBusy || checking}
              >
                <Camera size={16} /> {photoBusy ? t('scan.reading') : t('scan.capture')}
              </button>
            </div>
          )}

          {/* Ô chọn ảnh ẩn: trên điện thoại bấm vào sẽ mở thẳng camera để chụp mã QR. */}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="qscan-file"
            onChange={readPhoto}
          />

          {phase === 'found' && info && (
            <div className="qscan-result">
              <span className={`qscan-loc wh-${info.wh.toLowerCase()}`}>{info.loc}</span>
              <div className="qscan-meta">
                <span><em>{t('scan.rack')}</em><b>{info.rack}</b></span>
                <span><em>{t('scan.layer')}</em><b>{info.layer}</b></span>
                <span><em>{t('scan.slot')}</em><b>{info.slot}</b></span>
                <span><em>{t('scan.poHere')}</em><b>{info.poCount}</b></span>
                <span><em>{t('scan.fill')}</em><b>{info.fill}%</b></span>
              </div>
            </div>
          )}

          {phase !== 'found' && (
            <form className="qscan-manual" onSubmit={submitManual}>
              <label>
                <span>{t('scan.manual')}</span>
                <input
                  value={manual}
                  onChange={(event) => setManual(event.target.value)}
                  placeholder="GIF3-A1-1-1"
                  autoComplete="off"
                  spellCheck="false"
                />
              </label>
              <button type="submit" className="btn btn-ghost" disabled={!manual.trim() || checking}>
                {t('scan.check')}
              </button>
            </form>
          )}
        </div>

        <div className="group-foot">
          {/* Lỗi / nhắc ngắn ở chân hộp: mã không có trong sơ đồ, ảnh không thấy mã… */}
          <span className="qscan-hint">{hint}</span>
          <div className="group-foot-right">
            {phase === 'found' ? (
              <>
                <button type="button" className="btn btn-ghost qscan-redo" onClick={again} title={t('scan.again')}>
                  <RefreshCw size={13} />
                  <span>{t('scan.again')}</span>
                </button>
                <button type="button" className="btn btn-ghost qscan-add" onClick={addFound} disabled={queued} title={t('scan.addNext')}>
                  <ScanLine size={13} />
                  {queued ? t('scan.added') : (
                    <>
                      <span className="qscan-lbl-full">{t('scan.addNext')}</span>
                      <span className="qscan-lbl-short">{t('scan.addNextShort')}</span>
                    </>
                  )}
                </button>
                <button type="button" className="btn btn-primary" onClick={finish}>
                  <Check size={14} /> {total > 1 ? t('scan.doneCount', { n: total }) : t('scan.useOne')}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-ghost" onClick={onClose}>{t('scan.close')}</button>
                {/* Trang http thì "thử lại" cũng không mở được máy ảnh, nên chỉ mời chụp ảnh. */}
                {phase === 'blocked' && !insecure && (
                  <button type="button" className="btn btn-primary" onClick={startCamera}>
                    <Camera size={14} /> {t('scan.retry')}
                  </button>
                )}
                {queue.length > 0 && (
                  <button type="button" className="btn btn-primary" onClick={finish}>
                    <Check size={14} /> {t('scan.doneCount', { n: queue.length })}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
