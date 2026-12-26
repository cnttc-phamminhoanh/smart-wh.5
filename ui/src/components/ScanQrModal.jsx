import { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { AlertTriangle, Camera, Check, RefreshCw, ScanLine, X } from 'lucide-react';

import { api } from '../api.js';
import { parseLoc } from '../lib/qr.js';
import { useI18n } from '../lib/i18n.jsx';

/** Khung hình gửi cho bộ giải mã: đủ nét để đọc ô nhỏ mà vẫn giải mã nhanh. */
const MAX_SIDE = 720;
/** Giãn cách giữa hai lần thử giải mã — 8 lần/giây là đủ, không nóng máy. */
const TICK_MS = 120;
/** Nới vùng đọc rộng hơn khung ngắm một chút để mã hơi lệch vẫn đọc được. */
const CROP_PAD = 0.1;
/** Các mức vùng đọc, thử lần lượt: hẹp giữa khung → đúng khung → rộng hơn → cả khung.
    Mã nhỏ trên tờ chưa cắt ăn ngay ở mức hẹp; tem cầm sát (mã to hơn khung) ăn ở mức rộng. */
const ZOOMS = [0.62, 1, 1.35, 0];

/**
 * Vùng ảnh đem đi giải mã = đúng phần nằm trong khung ngắm vuông trên màn hình.
 *
 * Trước đây giải mã CẢ khung camera: khi tờ A4 chưa cắt có 6–9 mã cùng lọt vào,
 * bộ đọc vừa chậm vừa có thể đọc nhầm mã bên cạnh. Nay chỉ đọc phần trong khung,
 * nên mã được nhiều điểm ảnh hơn (nét hơn) và không lẫn mã khác.
 */
const decodeArea = (video, zoom = 1) => {
  const full = { sx: 0, sy: 0, sw: video.videoWidth, sh: video.videoHeight };
  const cam = video.parentElement;
  const frame = cam?.querySelector('.qscan-frame');
  if (!cam || !frame || zoom === 0) return full;
  const camBox = cam.getBoundingClientRect();
  const box = frame.getBoundingClientRect();
  if (!camBox.width || !box.width) return full;
  /* Video được cắt đầy khung (object-fit:cover) nên phải quy đổi toạ độ màn hình
     sang toạ độ thật của khung hình camera. */
  const cover = Math.max(camBox.width / video.videoWidth, camBox.height / video.videoHeight);
  const offX = (camBox.width - video.videoWidth * cover) / 2;
  const offY = (camBox.height - video.videoHeight * cover) / 2;
  const pad = box.width * CROP_PAD;
  let sx = (box.left - camBox.left - pad - offX) / cover;
  let sy = (box.top - camBox.top - pad - offY) / cover;
  let sw = (box.width + pad * 2) / cover;
  let sh = (box.height + pad * 2) / cover;
  /* Lượt phóng to: thu vùng đọc về giữa khung. Khi tờ A4 chưa cắt, các mã bên cạnh
     bị cắt dở vẫn lọt vào rìa khung và làm bộ đọc bắt nhầm góc mã → đọc mãi không ra.
     Thu hẹp lại thì chỉ còn mã đang ngắm. */
  if (zoom < 1) {
    sx += (sw * (1 - zoom)) / 2;
    sy += (sh * (1 - zoom)) / 2;
    sw *= zoom;
    sh *= zoom;
  }
  sx = Math.max(0, Math.min(sx, video.videoWidth - 2));
  sy = Math.max(0, Math.min(sy, video.videoHeight - 2));
  sw = Math.max(2, Math.min(sw, video.videoWidth - sx));
  sh = Math.max(2, Math.min(sh, video.videoHeight - sy));
  return { sx, sy, sw, sh };
};

/**
 * Quét mã QR dán trên ô kệ rồi trả về danh sách ô.
 *
 * Quét được NHIỀU ô trong một lần: mỗi mã đọc xong bấm "Thêm ô, quét tiếp" là ô đó vào
 * danh sách và máy ảnh bật lại ngay, quét tiếp ô thứ hai, thứ ba… Hàng nhiều thì chia một
 * PO ra 2–3 ô, khỏi phải mở lại hộp quét từ đầu cho từng ô.
 *
 * Đọc được cả hai kiểu mã đã in: đường dẫn `…/?o=GIF3-A1-1-1` và chữ `SWH:GIF3-A1-1-1`.
 * Chỉ dùng máy ảnh trực tiếp (không còn đường "chụp ảnh"): app đã chạy https nên trình
 * duyệt cho mở camera. Trang chạy http trong mạng nội bộ thì vẫn còn ô nhập tay.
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
  /** Giữ vòng quét để gọi lại từ chỗ khác (mã lạ thì phải bật máy ảnh chạy tiếp). */
  const tickRef = useRef(null);
  /** Đếm lượt quét để đổi mức vùng đọc (hẹp → rộng), tránh mã bên cạnh trên tờ chưa cắt. */
  const tickCount = useRef(0);

  const [phase, setPhase] = useState('starting'); // starting | live | blocked | found
  const [hint, setHint] = useState('');
  const [info, setInfo] = useState(null);
  const [manual, setManual] = useState('');
  const [checking, setChecking] = useState(false);
  /** Các ô đã chốt trong lần quét này, giữ đúng thứ tự quét. */
  const [queue, setQueue] = useState([]);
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
      setPhase(insecure ? 'blocked' : 'live');
      setHint(err?.status === 400 ? t('scan.unknown') : (err?.message || t('scan.unknown')));
      busyRef.current = false;
      /* Quét trúng mã không phải ô kệ (mã thùng hàng, mã lô…): phải bật máy ảnh chạy tiếp,
         không thì khung hình đứng im và người dùng tưởng app treo. */
      if (!insecure && streamRef.current) {
        videoRef.current?.play?.().catch(() => {});
        rafRef.current = window.setTimeout(() => tickRef.current?.(), 500);
      }
      window.setTimeout(() => { setHint(''); }, 2600);
    } finally {
      setChecking(false);
    }
  }, [insecure, t]);

  /** Một vòng: chụp khung hình hiện tại rồi thử giải mã. */
  const tick = useCallback(async () => {
    if (stopRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (video && canvas && video.readyState >= 2 && video.videoWidth) {
      const area = decodeArea(video, ZOOMS[tickCount.current % ZOOMS.length]);
      tickCount.current += 1;
      const scale = Math.min(1, MAX_SIDE / Math.max(area.sw, area.sh));
      const w = Math.max(2, Math.round(area.sw * scale));
      const h = Math.max(2, Math.round(area.sh * scale));
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(video, area.sx, area.sy, area.sw, area.sh, 0, 0, w, h);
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
      setPhase('blocked');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      if (stopRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      setPhase('live');
      busyRef.current = false;
      rafRef.current = window.setTimeout(tick, 300);
    } catch {
      setPhase('blocked');
    }
  }, [tick]);

  /* Gắn luồng camera vào thẻ video sau khi thẻ đã có trong DOM: lúc mở lại từ trạng thái
     "không mở được máy ảnh", thẻ video chỉ được dựng sau khi đổi phase. */
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamRef.current) return;
    if (video.srcObject !== streamRef.current) {
      video.srcObject = streamRef.current;
      video.play().catch(() => {});
    }
  }, [phase]);

  useEffect(() => {
    tickRef.current = tick;
  }, [tick]);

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
            {queue.length > 0 && <p className="qscan-head-sub">{t('scan.queued', { n: queue.length })}</p>}
          </div>
          <button type="button" className="btn-icon" onClick={onClose} aria-label={t('scan.close')} title={t('scan.close')}>
            <X size={16} />
          </button>
        </div>

        <div className="qscan-body">
          {/* Danh sách ô đã chốt: đặt ngay trên khung ngắm để lúc nào cũng biết đang có mấy ô. */}
          {queue.length > 0 && (
            <div className="qscan-queue">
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

          {/* Máy ảnh chỉ giữ trong DOM khi dùng được: trang http nội bộ không xin được
              camera nên bỏ hẳn khung đen, thay bằng một ô nhắc gọn. */}
          {phase === 'blocked' ? (
            <div className="qscan-off">
              <AlertTriangle size={18} />
              <div>
                <strong>{insecure ? t('scan.insecure') : t('scan.denied')}</strong>
                <p>{t('scan.offHint')}</p>
              </div>
            </div>
          ) : (
            <div className="qscan-cam" data-on={phase === 'live' || phase === 'starting'}>
              <video ref={videoRef} playsInline muted autoPlay />
              <canvas ref={canvasRef} />
              {(phase === 'live' || phase === 'starting') && <span className="qscan-frame" aria-hidden="true" />}
              {phase === 'starting' && (
                <span className="qscan-overlay"><Camera size={16} /> {t('scan.starting')}</span>
              )}
              {checking && (
                <span className="qscan-overlay is-soft">{t('scan.checking')}</span>
              )}
            </div>
          )}

          {phase === 'found' && info && (
            <div className="qscan-result">
              <div className="qscan-result-head">
                <span className={`qscan-loc wh-${info.wh.toLowerCase()}`}>{info.loc}</span>
                <span className="qscan-result-wh">{info.wh}</span>
              </div>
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
              <input
                value={manual}
                onChange={(event) => setManual(event.target.value)}
                placeholder={t('scan.manual')}
                autoComplete="off"
                spellCheck="false"
              />
              <button type="submit" className="btn btn-ghost" disabled={!manual.trim() || checking}>
                {t('scan.check')}
              </button>
            </form>
          )}
        </div>

        <div className="group-foot">
          {/* Lỗi / nhắc ngắn ở chân hộp: mã không có trong sơ đồ, mã đã chọn rồi… */}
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
                <button type="button" className="btn btn-ghost qscan-close" onClick={onClose}>{t('scan.close')}</button>
                {/* Trang http thì "thử lại" cũng không mở được máy ảnh, nên chỉ mời nhập tay. */}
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
