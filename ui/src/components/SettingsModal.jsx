import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Layers, Lock, Plus, Search, SlidersHorizontal, X } from 'lucide-react';

import { api } from '../api.js';
import { useI18n } from '../lib/i18n.jsx';
import { warehouseLabel, WAREHOUSES } from '../lib/warehouse.js';

/**
 * Một chỗ duy nhất cho 2 cấu hình của tài khoản: nhóm mã NPL và dãy kệ phụ trách.
 * Mỗi tab giữ thay đổi riêng; bấm Lưu chỉ gửi tab nào có thay đổi, tránh ghi đè nhầm.
 */
/**
 * Nhớ sơ đồ + danh sách dãy kệ đã tải của từng kho trong phiên làm việc:
 * đổi tab F3/F10 qua lại là hiện ngay, vẫn tải lại ngầm để không bị cũ.
 */
const WH_CACHE = new Map();
/* Nhớ danh sách nhóm mã hàng theo từ khoá: mở lại hộp cấu hình là có sẵn danh sách,
   không phải chờ tải lại rồi danh sách nhảy từ trống sang đầy (gây cảm giác giật). */
const TYPE_CACHE = new Map();

export default function SettingsModal({
  tab: initialTab = 'groups',
  groups: currentGroups,
  racks: currentRacks,
  onSaveGroups,
  onSaveRacks,
  onClose,
}) {
  const { t, lang } = useI18n();
  const [tab, setTab] = useState(initialTab);

  // --- Nhóm mã hàng ---
  const [text, setText] = useState('');
  const [items, setItems] = useState(() => TYPE_CACHE.get('') ?? []);
  const [searching, setSearching] = useState(false);
  const [groupSel, setGroupSel] = useState(() => [...currentGroups]);
  const [groupDirty, setGroupDirty] = useState(false);

  // --- Dãy kệ ---
  const [f3, setF3] = useState(null);
  /** Dãy kệ đang cấu hình cho kho nào (mỗi kho giữ danh sách riêng). */
  const [rackWh, setRackWh] = useState('F3');
  const [rackSel, setRackSel] = useState(() => [...currentRacks]);
  /**
   * Bản nháp riêng cho TỪNG kho: tick ở F3 rồi sang F10 tick tiếp thì cả hai đều còn,
   * bấm Lưu là lưu cả hai. Trước đây đổi kho là mất phần vừa tick của kho trước.
   */
  const draftsRef = useRef({});
  const [draftWhs, setDraftWhs] = useState([]);
  /** Dãy kệ người khác đã phụ trách: code → tên người giữ. */
  const [taken, setTaken] = useState(() => new Map());

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const key = text.trim();
    /* Đã tải đúng từ khoá này rồi (thường là lần mở trước): hiện ngay, không tải lại. */
    const cached = TYPE_CACHE.get(key);
    if (cached) {
      setItems(cached);
      setSearching(false);
      return undefined;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const result = await api.goodsTypes(key, controller.signal);
        const list = result.items ?? [];
        if (TYPE_CACHE.size > 40) TYPE_CACHE.clear();
        TYPE_CACHE.set(key, list);
        setItems(list);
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
    const controller = new AbortController();
    /* Đổi kho thì nạp lại sơ đồ, danh sách dãy kệ mình đang giữ và dãy người khác đang giữ. */
    const cached = WH_CACHE.get(rackWh);
    if (cached?.layout) {
      // Đã tải kho này rồi: hiện ngay, rồi cập nhật ngầm bên dưới.
      setF3(cached.layout);
      setTaken(cached.taken ?? new Map());
    } else {
      setF3(null);
    }
    // Đang có tick chưa lưu của kho này thì giữ nguyên, không lấy bản trên máy chủ đè lên.
    setRackSel(draftsRef.current[rackWh] ?? cached?.racks ?? []);
    api.warehouse(rackWh, controller.signal)
      .then((result) => {
        /* Bấm sang kho khác trong lúc chờ: kết quả cũ về muộn thì bỏ, không ghi đè kho mới. */
        if (controller.signal.aborted) return;
        const entry = WH_CACHE.get(rackWh) ?? {};
        WH_CACHE.set(rackWh, { ...entry, layout: result });
        setF3(result);
      })
      .catch((err) => {
        if (err.name !== 'AbortError') setError(err.message);
      });
    api.myRacks(rackWh, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        const map = new Map();
        (result.taken ?? []).forEach((item) => map.set(item.code, item.by));
        const entry = WH_CACHE.get(rackWh) ?? {};
        WH_CACHE.set(rackWh, { ...entry, racks: result.racks ?? [], taken: map });
        setTaken(map);
        setRackSel(draftsRef.current[rackWh] ?? (result.racks ?? []));
      })
      .catch(() => setTaken(new Map()));
    return () => controller.abort();
  }, [rackWh]);

  /** Tải sẵn kho còn lại để lần đầu bấm sang tab kia cũng không phải chờ. */
  useEffect(() => {
    if (!f3) return;
    WAREHOUSES
      .filter((code) => code !== rackWh && !WH_CACHE.get(code)?.layout)
      .forEach((code) => {
        Promise.all([api.warehouse(code), api.myRacks(code)])
          .then(([layout, mine]) => {
            const map = new Map();
            (mine.taken ?? []).forEach((item) => map.set(item.code, item.by));
            WH_CACHE.set(code, { layout, racks: mine.racks ?? [], taken: map });
          })
          .catch(() => {});
      });
  }, [f3, rackWh]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const racks = useMemo(() => f3?.layout?.map?.racks ?? [], [f3]);
  const zones = useMemo(() => f3?.layout?.zones ?? [], [f3]);

  /** Nhóm dãy theo khu, giữ đúng thứ tự dãy trong sơ đồ kho. */
  const rackGroups = useMemo(() => {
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

  const hasGroup = (code) => groupSel.includes(code);
  const hasRack = (code) => rackSel.includes(code);
  /** Dãy kệ người khác đang giữ thì không cho chọn. */
  const takenBy = (code) => taken.get(code) ?? '';

  const toggleGroup = (code) => {
    setGroupDirty(true);
    setGroupSel((list) => (list.includes(code)
      ? list.filter((item) => item !== code)
      : [...list, code]));
  };

  /** Ghi bản nháp của kho đang xem — mỗi kho giữ riêng nên đổi tab không mất. */
  const editRacks = (next) => {
    setRackSel(next);
    draftsRef.current = { ...draftsRef.current, [rackWh]: next };
    setDraftWhs(Object.keys(draftsRef.current).sort());
  };

  const toggleRack = (code) => {
    editRacks(rackSel.includes(code)
      ? rackSel.filter((item) => item !== code)
      : [...rackSel, code]);
  };

  const dirty = groupDirty || draftWhs.length > 0;

  const submit = async () => {
    if (!dirty) {
      onClose();
      return;
    }
    setSaving(true);
    setError('');
    try {
      if (groupDirty) {
        const result = await api.saveMyGroups(groupSel);
        onSaveGroups(result.groups ?? []);
      }
      // Lưu mọi kho đang có tick chưa lưu, rồi mới báo ra ngoài một lượt.
      const saved = [];
      for (const code of draftWhs) {
        const result = await api.saveMyRacks(draftsRef.current[code] ?? [], code);
        WH_CACHE.set(code, { ...(WH_CACHE.get(code) ?? {}), racks: result.racks ?? [] });
        saved.push({ wh: code, racks: result.racks ?? [] });
      }
      if (saved.length) {
        draftsRef.current = {};
        setDraftWhs([]);
        saved.forEach((item) => onSaveRacks(item.racks, item.wh));
      }
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const isGroups = tab === 'groups';
  const isRacks = tab === 'racks';
  const picked = isGroups ? groupSel : rackSel;
  const subTitle = isGroups ? t('groups.sub') : t('racks.sub');

  return (
    <div className="po-modal-root" role="presentation">
      <div className="po-modal-backdrop" onClick={onClose} />
      <div className="group-modal set-modal" role="dialog" aria-modal="true" aria-label={t('settings.title')}>
        <div className="group-head">
          <div>
            <h2>{t('settings.title')}</h2>
            <p>{subTitle}</p>
          </div>
          <button type="button" className="btn-icon" onClick={onClose} aria-label={t('groups.close')} title={t('groups.close')}>
            <X size={16} />
          </button>
        </div>

        <div className="set-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            className="set-tab"
            data-on={isGroups}
            aria-selected={isGroups}
            onClick={() => setTab('groups')}
          >
            <SlidersHorizontal size={13} />
            <span className="set-tab-full">{t('settings.tabGroups')}</span>
            <span className="set-tab-short">{t('settings.tabGroupsShort')}</span>
            <em>{groupSel.length || t('settings.emptyShort')}</em>
          </button>
          <button
            type="button"
            role="tab"
            className="set-tab"
            data-on={isRacks}
            aria-selected={isRacks}
            onClick={() => setTab('racks')}
          >
            <Layers size={13} />
            <span className="set-tab-full">{t('settings.tabRacks')}</span>
            <span className="set-tab-short">{t('settings.tabRacksShort')}</span>
            <em>{rackSel.length || t('settings.emptyShort')}</em>
          </button>
        </div>

        {isGroups && (
          <>
            <div className="group-search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={text}
                placeholder={t('groups.searchPh')}
                aria-label={t('groups.searchPh')}
                autoComplete="off"
                onChange={(event) => setText(event.target.value)}
              />
              {text && (
                <button
                  type="button"
                  className="search-x"
                  onClick={() => setText('')}
                  aria-label={t('filter.clearInput')}
                  title={t('filter.clearInput')}
                >
                  <X size={11} />
                </button>
              )}
            </div>

            <div className="group-list">
              {searching && items.length === 0 && <div className="group-empty">{t('filter.searching')}</div>}
              {!searching && items.length === 0 && <div className="group-empty">{t('groups.empty')}</div>}
              {items.map((item) => (
                <button
                  key={item.code}
                  type="button"
                  className="group-item"
                  data-on={hasGroup(item.code)}
                  onClick={() => toggleGroup(item.code)}
                >
                  <span className="group-code">{item.code}</span>
                  <span className="group-name">{item.name || '—'}</span>
                  {item.poCount > 0 && <span className="group-count">{item.poCount} PO</span>}
                  <span className="group-toggle" aria-hidden="true">
                    {hasGroup(item.code) ? <Check size={12} /> : <Plus size={12} />}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        {isRacks && (
          <div className="rack-scroll">
            <div className="rack-whs" role="group" aria-label={t('wh.whPick')}>
              <div className="pk-whs">
                {WAREHOUSES.map((code) => (
                  <button
                    key={code}
                    type="button"
                    className="pk-wh"
                    data-on={rackWh === code}
                    aria-pressed={rackWh === code}
                    onClick={() => setRackWh(code)}
                  >
                    {t('wh.whName', { wh: code })}
                  </button>
                ))}
              </div>
            </div>
            {!f3 && !error && <div className="group-empty">{t('wh.loading')}</div>}
            {rackGroups.map((group) => {
              const pickable = group.list
                .map((rack) => rack.code)
                .filter((code) => !takenBy(code));
              const allOn = pickable.length > 0 && pickable.every((code) => hasRack(code));
              return (
              <section className="rack-group" key={group.code}>
                <div className="rack-group-head">
                  <b>{group.code}</b>
                  <span>{group.label}</span>
                  <button
                    type="button"
                    className="rack-group-all"
                    onClick={() => {
                      if (pickable.length === 0) return;
                      editRacks(allOn
                        ? rackSel.filter((code) => !pickable.includes(code))
                        : [...rackSel, ...pickable.filter((code) => !rackSel.includes(code))]);
                    }}
                    disabled={pickable.length === 0}
                  >
                    {allOn ? t('racks.unAll') : t('racks.selectAll')}
                  </button>
                </div>
                <div className="rack-grid">
                  {group.list.map((rack) => {
                    const owner = takenBy(rack.code);
                    return (
                      <button
                        key={rack.code}
                        type="button"
                        className="rack-tile"
                        data-on={hasRack(rack.code)}
                        data-taken={owner ? 'true' : undefined}
                        disabled={Boolean(owner)}
                        title={owner ? t('racks.takenBy', { name: owner }) : rack.code}
                        onClick={() => {
                          if (!owner) toggleRack(rack.code);
                        }}
                      >
                        {hasRack(rack.code) && <Check size={11} />}
                        {rack.code}
                        {owner && <Lock size={9} />}
                      </button>
                    );
                  })}
                </div>
              </section>
              );
            })}
          </div>
        )}

        <div className="group-picked">
              <span className="group-picked-label">
                {isGroups
                  ? t('groups.selected', { n: picked.length })
                  : t('racks.selected', { n: picked.length })}
              </span>
              <div className="group-chips">
                {picked.length === 0 && (
                  <span className="group-chip-empty">
                    {isGroups ? t('groups.noneSelected') : t('racks.noneSelected')}
                  </span>
                )}
                {picked.map((code) => (
                  <span className="chip" key={code}>
                    <span className="chip-code">{code}</span>
                    <button
                      type="button"
                      className="chip-remove"
                      onClick={() => (isGroups ? toggleGroup(code) : toggleRack(code))}
                      aria-label={t(isGroups ? 'groups.removeAria' : 'racks.removeAria', { code })}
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
            onClick={() => {
              if (isGroups) {
                setGroupDirty(true);
                setGroupSel([]);
              } else {
                editRacks([]);
              }
            }}
            disabled={picked.length === 0 || saving}
          >
            {isGroups ? t('groups.clear') : t('racks.clear')}
          </button>
          <div className="group-foot-right">
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              {isGroups ? t('groups.cancel') : t('racks.cancel')}
            </button>
            <button type="button" className="btn btn-primary" onClick={submit} disabled={saving}>
              {saving ? t('settings.saving') : t('settings.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
