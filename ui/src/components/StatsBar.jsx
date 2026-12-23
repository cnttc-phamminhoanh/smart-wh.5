import { useState } from 'react';
import { ChevronDown } from 'lucide-react';

import { countStatus } from '../lib/status.js';
import { formatNumber, formatUsd } from '../lib/format.js';
import { useI18n } from '../lib/i18n.jsx';

const CARDS = [
  { key: 'total', labelKey: 'stat.total', noteKey: 'stat.totalNote', emoji: '📦', tone: 'pink' },
  { key: 'iqc', labelKey: 'stat.iqc', noteKey: 'stat.iqcNote', emoji: '⏳', tone: 'amber' },
  { key: 'received', labelKey: 'stat.received', noteKey: 'stat.receivedNote', emoji: '💰', tone: 'violet' },
  { key: 'notArrived', labelKey: 'stat.notArrived', noteKey: 'stat.notArrivedNote', emoji: '🚚', tone: 'lemon' },
  { key: 'late', labelKey: 'stat.late', noteKey: 'stat.lateNote', emoji: '⚠️', tone: 'coral' },
];

export default function StatsBar({ stats, loading }) {
  const { t } = useI18n();
  /* Điện thoại: gói 5 thẻ vào MỘT thẻ gọn, bấm mũi tên trong thẻ "Tổng PO" mới sổ ra
     thành một cột (xem CSS ≤700). Trên máy tính nút này bị ẩn, vẫn hiện đủ 5 thẻ. */
  const [open, setOpen] = useState(false);
  const statusCounts = stats?.statusCounts ?? {};

  const iqcCount = stats?.iqcCount ?? (stats ? countStatus(statusCounts, 'Dang doi kiem IQC') : null);
  const notArrivedCount = stats?.notArrivedCount
    ?? (stats ? countStatus(statusCounts, 'Hang chua ve nha may') : null);
  // Giá trị lô đang chờ kiểm IQC (USD): SQL đã tính sẵn temp_rcv_usd.
  const pendingUsd = Number(stats?.pendingValueUsd ?? 0);

  const values = {
    total: stats ? formatNumber(stats.totalRows) : '–',
    received: pendingUsd > 0 ? formatUsd(pendingUsd) : '–',
    iqc: iqcCount === null || iqcCount === undefined ? '–' : formatNumber(iqcCount),
    notArrived: notArrivedCount === null || notArrivedCount === undefined ? '–' : formatNumber(notArrivedCount),
    late: stats ? formatNumber(stats.lateCount) : '–',
  };

  return (
    <section
      className="stats-grid"
      aria-label={t('stat.total')}
      aria-busy={loading}
      data-open={open ? 'true' : undefined}
    >
      {CARDS.map((card, index) => (
        <div className="stat-card" key={card.key} title={t(card.noteKey)}>
          <span className="stat-icon" data-tone={card.tone} aria-hidden="true">{card.emoji}</span>
          <div className="stat-body">
            <div className="stat-label">{t(card.labelKey)}</div>
            <div className="stat-value">{values[card.key]}</div>
          </div>
          {/* Chỉ thẻ đầu tiên có nút sổ ra / thu lại: đặt ngay trong thẻ, không chiếm thêm hàng. */}
          {index === 0 && (
            <button
              type="button"
              className="stats-toggle"
              onClick={() => setOpen((value) => !value)}
              aria-expanded={open}
              title={open ? t('stat.less') : t('stat.more', { n: CARDS.length - 1 })}
            >
              <ChevronDown size={14} data-open={open ? 'true' : undefined} />
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
