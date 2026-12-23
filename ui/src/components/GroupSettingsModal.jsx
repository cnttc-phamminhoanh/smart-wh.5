import { useEffect, useRef, useState } from 'react';
import { Check, Plus, Search, X } from 'lucide-react';

import { api } from '../api.js';
import { useI18n } from '../lib/i18n.jsx';

/**
 * Cấu hình nhóm mã NPL cho tài khoản đang đăng nhập.
 * Danh sách PO chỉ hiện 30 ngày gần nhất trong các nhóm mã đã chọn.
 */
export default function GroupSettingsModal({ groups: current, onSave, onClose }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [items, setItems] = useState([]);
  const [selected, setSelected] = useState(() => [...current]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const result = await api.goodsTypes(text.trim(), controller.signal);
        setItems(result.items ?? []);
      } catch (err) {
        if (err.name !== 'AbortError') setItems([]);
      } finally {
        setSearching(false);
      }
    }, 240);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text]);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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
      const result = await api.saveMyGroups(selected);
      onSave(result.groups ?? []);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="po-modal-root" role="presentation">
      <div className="po-modal-backdrop" onClick={onClose} />
      <div className="group-modal" role="dialog" aria-modal="true" aria-label={t('groups.title')}>
        <div className="group-head">
          <div>
            <h2>{t('groups.title')}</h2>
            <p>{t('groups.sub')}</p>
          </div>
          <button type="button" className="btn-icon" onClick={onClose} aria-label={t('groups.close')} title={t('groups.close')}>
            <X size={16} />
          </button>
        </div>

        <div className="group-search">
          <Search size={14} aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={text}
            placeholder={t('groups.searchPh')}
            aria-label={t('groups.searchPh')}
            onChange={(event) => setText(event.target.value)}
          />
        </div>

        <div className="group-list">
          {searching && items.length === 0 && <div className="group-empty">{t('filter.searching')}</div>}
          {!searching && items.length === 0 && <div className="group-empty">{t('groups.empty')}</div>}
          {items.map((item) => (
            <button
              key={item.code}
              type="button"
              className="group-item"
              data-on={has(item.code)}
              onClick={() => toggle(item.code)}
            >
              <span className="group-code">{item.code}</span>
              <span className="group-name">{item.name || '—'}</span>
              {item.poCount > 0 && <span className="group-count">{item.poCount} PO</span>}
              {has(item.code) ? <Check size={14} color="#0d8f76" /> : <Plus size={14} color="#b8adc8" />}
            </button>
          ))}
        </div>

        <div className="group-picked">
          <span className="group-picked-label">{t('groups.selected', { n: selected.length })}</span>
          <div className="group-chips">
            {selected.length === 0 && <span className="group-chip-empty">{t('groups.noneSelected')}</span>}
            {selected.map((code) => (
              <span className="chip" key={code}>
                <span className="chip-code">{code}</span>
                <button
                  type="button"
                  className="chip-remove"
                  onClick={() => toggle(code)}
                  aria-label={t('groups.removeAria', { code })}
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
            {t('groups.clear')}
          </button>
          <div className="group-foot-right">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              {t('groups.cancel')}
            </button>
            <button type="button" className="btn btn-primary" onClick={submit} disabled={saving}>
              {saving ? t('groups.saving') : t('groups.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
