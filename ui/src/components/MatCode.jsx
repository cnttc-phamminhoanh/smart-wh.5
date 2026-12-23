// Mã NPL có dạng M1xxxx … M6xxxx. Hai ký tự đầu cho biết nhóm nguyên phụ liệu.
// Chỉ tô màu 2 ký tự nhóm, phần số phía sau giữ màu chữ thường cho dễ đọc.
const FAMILIES = new Set(['1', '2', '3', '4', '5', '6']);

export default function MatCode({ code, className = 'mat-no', title }) {
  const text = String(code ?? '').trim();
  if (!text) return <span className={className}>—</span>;

  const family = /^M([1-6])/i.test(text) ? text[1] : null;
  if (!FAMILIES.has(family)) {
    return <span className={className} title={title}>{text}</span>;
  }

  return (
    <span className={className} title={title ?? text}>
      <span className="mat-fam" data-fam={family}>{text.slice(0, 2)}</span>
      {text.slice(2)}
    </span>
  );
}
