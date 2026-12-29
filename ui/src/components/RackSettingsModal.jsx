import { useEffect, useMemo, useState } from 'react';
import { Check, X } from 'lucide-react';

import { api } from '../api.js';
import { useI18n } from '../lib/i18n.jsx';
import { warehouseLabel } from '../lib/warehouse.js';

/**
 * "Dãy kệ tôi quản lý" — chọn những dãy kệ (A1, B3, D7…) mình phụ trách.
 * Khi xếp PO lên kệ, hệ thống dựa vào danh sách này để gợi ý ô trống trước.
 */
/**
 * Sơ đồ kho chỉ đổi khi có người sửa cấu hình, nên giữ lại kết quả lần tải trước.
 * Nhờ vậy mỗi lần mở hộp cấu hình, danh sách dãy kệ hiện ra NGAY, không còn cảnh
 * "Đang tải…" rồi lưới dãy kệ mới bật vào làm giao diện nhấp nháy/giật.
 */
let rackCache = null;

export default function RackSettingsModal({ racks: current, onSave, onClose }) {
  const { t, lang } = useI18n();
  const [data, setData] = useState(() => rackCache);
  const [selected, setSelected] = useState(() => [...current]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    /* Đã có sẵn dữ liệu cũ: vẫn tải lại cho chắc, nhưng không xoá trắng màn hình. */
    const controller = new AbortController();
    api.warehouseF3(controller.signal)
      .then((result) => {
        rackCache = result;
        setData(result);
      })
      .catch((err) => {
        if (err.name !== 'AbortError') setError(err.message);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const racks = useMemo(() => data?.layout?.map?.racks ?? [], [data]);
  const zones = useMemo(() => data?.layout?.zones ?? [], [data]);

  /** Nhóm dãy theo khu, khu nào có trong sơ đồ mới hiện. */
  const groups = useMemo(() => {
    const out = [];
    racks.forEach((rack) => {
      let group = out.find((item) => item.code === rack.zone);
      if (!group) {
        group = { code: rack.zone, list: [] };
        out.push(group);
      }
      group.list.push(rack);
    });
    out.forEach((group) => {
      group.list.sort((a, b) => (a.label.r - b.label.r) || (a.label.c - b.label.c));
      const zone = zones.find((item) => item.code === group.code);
      group.label = zone ? warehouseLabel(zone, lang) : group.code;
    });
    return out;
  }, [racks, zones, lang]);

  const has = (code) => selected.includes(code);

  const toggle = (code) => {
    setSelected((list) => (list.includes(code)
      ? list.filter((item) => item !== code)
      : [...list, code]));
  };

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const result = await api.saveMyRacks(selected);
      onSave(result.racks ?? []);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="po-modal-root" role="presentation">
      <div className="po-modal-backdrop" onClick={onClose} />
      <div className="group-modal rack-modal" role="dialog" aria-modal="true" aria-label={t('racks.title')}>
        <div className="group-head">
          <div>
            <h2>{t('racks.title')}</h2>
            <p>{t('racks.sub')}</p>
          </div>
          <button type="button" className="btn-icon" onClick={onClose} aria-label={t('racks.close')} title={t('racks.close')}>
            <X size={16} />
          </button>
        </div>

        <div className="rack-scroll">
          {!data && !error && <div className="group-empty">{t('wh.loading')}</div>}
          {groups.map((group) => (
            <section className="rack-group" key={group.code}>
              <div className="rack-group-head">
                <b>{group.code}</b>
                <span>{group.label}</span>
                <button
                  type="button"
                  className="rack-group-all"
                  onClick={() => {
                    const codes = group.list.map((rack) => rack.code);
                    const allOn = codes.every((code) => has(code));
                    setSelected((list) => (allOn
                      ? list.filter((code) => !codes.includes(code))
                      : [...list, ...codes.filter((code) => !list.includes(code))]));
                  }}
                >
                  {group.list.every((rack) => has(rack.code)) ? t('racks.unAll') : t('racks.selectAll')}
                </button>
              </div>
              <div className="rack-grid">
                {group.list.map((rack) => (
                  <button
                    key={rack.code}
                    type="button"
                    className="rack-tile"
                    data-on={has(rack.code)}
                    onClick={() => toggle(rack.code)}
                  >
                    {has(rack.code) && <Check size={11} />}
                    {rack.code}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>

        <div className="group-picked">
          <span className="group-picked-label">{t('racks.selected', { n: selected.length })}</span>
          <div className="group-chips">
            {selected.length === 0 && <span className="group-chip-empty">{t('racks.noneSelected')}</span>}
            {selected.map((code) => (
              <span className="chip" key={code}>
                <span className="chip-code">{code}</span>
                <button
                  type="button"
                  className="chip-remove"
                  onClick={() => toggle(code)}
                  aria-label={t('racks.removeAria', { code })}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        </div>

        {error && <div className="group-error">{error}</div>}

        <div className="group-foot">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setSelected([])}
            disabled={selected.length === 0 || saving}
          >
            {t('racks.clear')}
          </button>
          <div className="group-foot-right">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              {t('racks.cancel')}
            </button>
            <button type="button" className="btn btn-primary" onClick={submit} disabled={saving}>
              {saving ? t('racks.saving') : t('racks.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
