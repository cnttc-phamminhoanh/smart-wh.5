/*
 * "Thông báo" — một cửa duy nhất cho các việc thủ kho cần xử lý trên bảng tồn kho:
 *   1. Tồn lệch mà lô đang ở nhiều ô kệ → xử lý tồn giảm hoặc tồn tăng (DeductPanel / IncreasePanel).
 *   2. Lô đã nhập chính thức, tách 101/122 nhưng ô kệ chưa ghi kho → khai kho (StAssignPanel).
 * Hai panel con giữ nguyên hành vi của chúng, chỉ ẩn phần tiêu đề để nằm gọn trong cửa này.
 */
import { useState } from 'react';
import { Bell, X } from 'lucide-react';

import { useI18n } from '../../lib/i18n.jsx';
import DeductPanel from './DeductPanel.jsx';
import IncreasePanel from './IncreasePanel.jsx';
import StAssignPanel from './StAssignPanel.jsx';

export default function NotifPanel({ onClose, onDone, dedCount = 0, incCount = 0, stCount = 0, initial = '' }) {
  const { t } = useI18n();
  const slotCount = dedCount + incCount;
  /* Mở từ thông báo ngoài header thì vào đúng tab đã bấm; mở từ nút chuông thì
     ưu tiên tab đang có việc. */
  const [tab, setTab] = useState(() => {
    if (initial === 'st' && stCount > 0) return 'st';
    return slotCount > 0 ? 'ded' : 'st';
  });

  return (
    <div className="stk-sheet wide">
      <div className="stk-sheet-head">
        <div>
          <h3>
            <Bell size={14} />
            {' '}
            {t('stock.notif.title')}
          </h3>
        </div>
        <button type="button" className="btn-icon" onClick={onClose} aria-label={t('stock.close')} title={t('stock.close')}>
          <X size={15} />
        </button>
      </div>

      <div className="stk-notif-tabs">
        <button
          type="button"
          className={`stk-notif-tab${tab === 'ded' ? ' on' : ''}`}
          onClick={() => setTab('ded')}
        >
          {t('stock.notif.ded')}
          <span className="stk-count">{slotCount}</span>
        </button>
        <button
          type="button"
          className={`stk-notif-tab${tab === 'st' ? ' on' : ''}`}
          onClick={() => setTab('st')}
        >
          {t('stock.notif.st')}
          <span className="stk-count">{stCount}</span>
        </button>
      </div>

      <div className="stk-notif-pane">
        {tab === 'st'
          ? <StAssignPanel onClose={onClose} onDone={onDone} />
          : (
            <div className="stk-slot-list">
              <DeductPanel embedded onClose={onClose} onDone={onDone} />
              <IncreasePanel embedded onClose={onClose} onDone={onDone} />
            </div>
          )}
      </div>
    </div>
  );
}
