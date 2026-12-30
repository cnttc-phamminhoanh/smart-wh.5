import { statusInfo } from '../lib/status.js';
import { useI18n } from '../lib/i18n.jsx';

/* Kết quả IQC đi kèm chip trạng thái: 0 chưa kiểm, 1 đạt, 2 không đạt, 3 miễn kiểm. */
const IQC_TONES = { 0: 'amber', 1: 'mint', 2: 'coral', 3: 'blue' };

const iqcCodeOf = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const code = Number(value);
  return Number.isInteger(code) && code >= 0 && code <= 3 ? code : null;
};

export default function StatusBadge({ status, short = false, iqc = null, qcPending = 0, detail = '' }) {
  const { t } = useI18n();
  const info = statusInfo(status);
  const code = iqcCodeOf(iqc);
  /* Kiểm đạt nhưng QC chưa đồng ý đơn: chip ghi rõ "chờ QC duyệt" thay vì chỉ "Đạt". */
  const waitingQc = code === 1 && Number(qcPending) > 0;
  const baseLabel = info.labelKey ? t(info.labelKey) : (info.raw || t('status.unknown'));

  let label = baseLabel;
  let text = short && info.shortKey ? t(info.shortKey) : baseLabel;
  let tone = info.tone;
  if (code !== null) {
    const key = waitingQc ? 'status.iqc1q' : `status.iqc${code}`;
    const shortKey = waitingQc ? 'status.iqc1qShort' : `status.iqc${code}Short`;
    label = t(key);
    text = short ? t(shortKey) : label;
    tone = waitingQc ? 'amber' : IQC_TONES[code];
  }

  return (
    <span className="badge" data-tone={tone} title={detail ? `${label} · ${detail}` : label}>
      <span className="badge-text">{text}</span>
    </span>
  );
}
