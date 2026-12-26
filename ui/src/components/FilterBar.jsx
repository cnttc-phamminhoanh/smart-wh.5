import { useEffect, useRef, useState } from 'react';
import { Clock, Search, Tag, X } from 'lucide-react';

import { useI18n } from '../lib/i18n.jsx';

const RECENT_KEY = 'swh.recent.types.v1';
const MAX_RECENT = 6;

const readRecent = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((item) => typeof item === 'string' && item.trim()).slice(0, MAX_RECENT)
      : [];
  } catch {
    return [];
  }
};

const writeRecent = (list) => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* trình duyệt chặn localStorage thì bỏ qua */
  }
};

/**
 * Một ô tìm kiếm duy nhất + nút "Tìm" (Enter cũng được).
 * Bấm vào ô sẽ hiện gợi ý: từ khóa tìm gần đây (xoá được) và nhóm mã của tài khoản.
 */
export default function FilterBar({ value, onSearch, onClear, groups = [] }) {
  const { t } = useI18n();
  const [text, setText] = useState(value ?? '');
  const [recent, setRecent] = useState(readRecent);
  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const inputRef = useRef(null);
  const wrapRef = useRef(null);
  const helpRef = useRef(null);

  // Khi trang reset (bấm xoá) thì ô nhập cũng trống theo.
  useEffect(() => {
    setText(value ?? '');
  }, [value]);

  // Bấm ra ngoài thì đóng bảng gợi ý / chú thích.
  useEffect(() => {
    if (!open && !helpOpen) return undefined;
    const onPointer = (event) => {
      if (!wrapRef.current?.contains(event.target)) setOpen(false);
      if (!helpRef.current?.contains(event.target)) setHelpOpen(false);
    };
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      setHelpOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, helpOpen]);

  const remember = (keyword) => {
    const clean = keyword.trim();
    if (!clean) return;
    const next = [clean, ...readRecent().filter((item) => item !== clean)].slice(0, MAX_RECENT);
    writeRecent(next);
    setRecent(next);
  };

  const submit = (event) => {
    event?.preventDefault();
    remember(text);
    setOpen(false);
    onSearch(text.trim());
  };

  const pick = (keyword) => {
    setText(keyword);
    remember(keyword);
    setOpen(false);
    onSearch(keyword);
  };

  const clear = () => {
    setText('');
    onClear();
    setOpen(false);
    inputRef.current?.focus();
  };

  const removeRecent = (keyword) => {
    const next = readRecent().filter((item) => item !== keyword);
    writeRecent(next);
    setRecent(next);
  };

  const clearRecent = () => {
    writeRecent([]);
    setRecent([]);
  };

  const hasSuggestion = recent.length > 0 || groups.length > 0;

  return (
    <section className="card filter-card">
      <form className="filter-row" onSubmit={submit}>
        <div className="search-wrap" ref={wrapRef}>
          <div className="search-inner">
            <div className="search-box" data-active={Boolean(value || text)}>
            <Search className="search-icon" aria-hidden="true" />
            <input
              ref={inputRef}
              className="search-input"
              type="search"
              value={text}
              placeholder={t('filter.typePlaceholder')}
              aria-label={t('filter.typeAria')}
              autoComplete="off"
              onFocus={() => {
                setOpen(true);
                setHelpOpen(false);
              }}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setOpen(false);
                  event.currentTarget.blur();
                }
              }}
            />

            {(text || value) && (
              <button
                type="button"
                className="search-clear"
                onClick={clear}
                title={t('filter.clearInput')}
                aria-label={t('filter.clear')}
              >
                <X size={13} />
              </button>
            )}

            {/* Nút trợ giúp nằm ngay trong ô nhập, sát mép phải */}
            <div className="help-wrap" ref={helpRef}>
              <button
                type="button"
                className="search-help"
                data-open={helpOpen}
                onClick={() => setHelpOpen((current) => !current)}
                aria-expanded={helpOpen}
                title={t('filter.helpTitle')}
                aria-label={t('filter.helpTitle')}
              >
                <span aria-hidden="true">?</span>
              </button>
              {helpOpen && (
                <div className="search-help-pop">
                  <p>{t('filter.tipType')}</p>
                </div>
              )}
            </div>
          </div>

          {open && hasSuggestion && (
            <div className="search-suggest">
              {recent.length > 0 && (
                <div className="suggest-block">
                  <div className="suggest-head">
                    <span><Clock size={12} /> {t('filter.recent')}</span>
                    <button type="button" className="suggest-clear" onClick={clearRecent}>
                      {t('filter.recentClear')}
                    </button>
                  </div>
                  <div className="suggest-chips">
                    {recent.map((keyword) => (
                      <span className="suggest-chip" key={keyword}>
                        <button type="button" className="suggest-pick" onClick={() => pick(keyword)}>
                          {keyword}
                        </button>
                        <button
                          type="button"
                          className="suggest-remove"
                          onClick={() => removeRecent(keyword)}
                          aria-label={t('filter.removeRecentAria', { q: keyword })}
                        >
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {groups.length > 0 && (
                <div className="suggest-block">
                  <div className="suggest-head">
                    <span><Tag size={12} /> {t('filter.myGroups')}</span>
                  </div>
                  <div className="suggest-chips">
                    {groups.map((code) => (
                      <button key={code} type="button" className="suggest-chip is-plain" onClick={() => pick(code)}>
                        {code}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          </div>
        </div>

        {/* Nút Tìm giữ nguyên dáng mọi lúc: đang tải danh sách là việc của bảng,
            không làm nút mờ đi hay quay kính lúp. */}
        <button type="submit" className="search-go">
          <Search size={13} />
          {t('filter.search')}
        </button>
      </form>
    </section>
  );
}
