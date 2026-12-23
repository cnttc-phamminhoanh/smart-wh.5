import { statusInfo } from '../lib/status.js';
import { useI18n } from '../lib/i18n.jsx';

export default function StatusBadge({ status, short = false }) {
  const { t } = useI18n();
  const info = statusInfo(status);
  const label = info.labelKey ? t(info.labelKey) : (info.raw || t('status.unknown'));
  const text = short && info.shortKey ? t(info.shortKey) : label;

  return (
    <span className="badge" data-tone={info.tone} title={label}>
      <span className="badge-text">{text}</span>
    </span>
  );
}
