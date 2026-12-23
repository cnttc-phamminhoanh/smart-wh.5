import fs from 'node:fs';
const FILE = 'app.css';
let css = fs.readFileSync(FILE, 'utf8');
const cut = (block) => {
  if (!css.includes(block)) throw new Error('không thấy: ' + block.slice(0, 40));
  css = css.replace(block, '');
};
cut('.user-chip[data-on="true"] { border-color: #cbb8e6; }\n');
cut(`.user-groups {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #f4eefb;
  color: var(--violet-ink);
  font-size: 10.5px;
  font-weight: 700;
}
`);
fs.writeFileSync(FILE, css, 'utf8');
console.log('đã bỏ CSS thẻ nhóm trong nút tài khoản');
