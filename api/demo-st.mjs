/* Dữ liệu mẫu cho hộp「Thông báo」của bảng "Cập nhật vị trí tồn kho".
   Chạy trong thư mục api:  node demo-st.mjs add | del

   A) Lô chưa rõ kho — M61002000302 / 260804003-35-A (BI: 101 = 80, 122 = 65)
      Ô GIF3-D1-1-2 = 95, ô GIF3-D1-1-3 = 50, chưa ghi kho → tab「Chọn kho」.
   B) Tồn giảm, lô nằm 2 ô — M21002C00095 / 260309001-70-A (BI kho 122 = 120)
      Ô GIF3-A1-1-1 = 80, ô GIF3-D1-2-7 = 70 (tổng 150) → cần chọn ô để trừ 30.
   Sau khi `add`, gọi một vòng đồng bộ (runStockSync) để việc "chọn ô kệ để trừ" được phát hiện. */
import sql from 'mssql';
import { config } from './src/config.mjs';

const A = { mat: 'M61002000302', lot: '260804003-35-A', name: 'DEMO vải cuộn khai kho', unit: 'PCS' };
const B = { mat: 'M21002C00095', lot: '260309001-70-A', name: 'DEMO tồn giảm chọn ô', unit: 'PCS' };
const MARK = 'DEMOST|%'; // entry_key của mọi dòng mẫu → xoá lại rất gọn

const action = process.argv[2] || 'add';
if (!['add', 'del'].includes(action)) {
  console.log('dùng: node demo-st.mjs add | del');
  process.exit(1);
}

const buildAuth = (db) => (db.domain
  ? { authentication: { type: 'ntlm', options: { domain: db.domain, userName: db.user, password: db.password } } }
  : { user: db.user, password: db.password });

const connect = async (db) => new sql.ConnectionPool({
  server: db.server,
  port: db.port,
  database: db.database,
  encrypt: db.encrypt,
  trustServerCertificate: db.trustServerCertificate,
  options: db.options,
  pool: { max: 3, min: 0 },
  ...buildAuth(db),
}).connect();

/** Xoá toàn bộ dòng mẫu cũ (cả 2 ca) — chạy trước cả `add` và `del` để không nhân đôi. */
const clearDemo = () => pool.request()
  .query(`DELETE FROM swh.wh_placements WHERE entry_key LIKE '${MARK}'`);

/** Đóng việc chờ trừ của lô B để danh sách thông báo sạch. */
const closeDemoTasks = () => pool.request()
  .input('mat', B.mat).input('lot', B.lot)
  .query(`
    INSERT INTO swh.user_events (username, actor, action, detail)
    SELECT '__stock__', 'demo-clean', 'deduct_done', CONCAT('{"src":', e.id, ',"picks":[],"by":"demo-clean"}')
    FROM swh.user_events e
    WHERE e.username = '__stock__' AND e.action = 'deduct_open'
      AND JSON_VALUE(e.detail, '$.mat') = @mat AND JSON_VALUE(e.detail, '$.lot') = @lot`);

const pool = await connect(config.db);
try {
  const cleared = await clearDemo();

  if (action === 'del') {
    const closed = await closeDemoTasks();
    console.log('đã xoá demo:', cleared.rowsAffected[0], 'dòng kệ; đóng', closed.rowsAffected[0], 'việc chờ');
  } else {
    /* A) Ô kệ có hàng nhưng chưa ghi kho: st_no rỗng, warehouse = khung kệ thật. */
    await pool.request()
      .input('mat', A.mat).input('lot', A.lot)
      .query(`
        INSERT INTO swh.wh_placements
          (st_no, warehouse, loc, entry_key, po_no, po_id, mat_no, mat_name, qty, unit,
           placed_by, placed_at, placed_on, pn_no, pn_id, made_lot, add_flag, usd_pri, usd_amt)
        VALUES
          ('', 'F3', 'GIF3-D1-1-2', 'DEMOST|A|1', 'POGI261224001', 1, @mat, N'DEMO vải cuộn khai kho', 95, 'PCS',
           'STOCK', GETDATE(), CAST(GETDATE() AS date), 'PN261224001', 7, @lot, 2, 1.25, 118.75),
          ('', 'F3', 'GIF3-D1-1-3', 'DEMOST|A|2', 'POGI261224001', 1, @mat, N'DEMO vải cuộn khai kho', 50, 'PCS',
           'STOCK', GETDATE(), CAST(GETDATE() AS date), 'PN261224001', 7, @lot, 2, 1.25, 62.50)`);

    /* B) Cùng một lô nằm 2 ô của kho 122, tổng lớn hơn tồn BI → phải chọn ô để trừ. */
    await pool.request()
      .input('mat', B.mat).input('lot', B.lot)
      .query(`
        INSERT INTO swh.wh_placements
          (st_no, warehouse, loc, entry_key, po_no, po_id, mat_no, mat_name, qty, unit,
           placed_by, placed_at, placed_on, pn_no, pn_id, made_lot, add_flag, usd_pri, usd_amt)
        VALUES
          ('122', 'F3', 'GIF3-A1-1-1', 'DEMOST|B|1', 'POV260309001', 1, @mat, N'DEMO tồn giảm chọn ô', 80, 'PCS',
           'STOCK', GETDATE(), CAST(GETDATE() AS date), '', 0, @lot, 2, 2, 160),
          ('122', 'F3', 'GIF3-D1-2-7', 'DEMOST|B|2', 'POV260309001', 1, @mat, N'DEMO tồn giảm chọn ô', 70, 'PCS',
           'STOCK', GETDATE(), CAST(GETDATE() AS date), '', 0, @lot, 2, 2, 140)`);

    const chk = await pool.request()
      .query(`SELECT mat_no, made_lot, loc, st_no, qty FROM swh.wh_placements
              WHERE entry_key LIKE '${MARK}' ORDER BY entry_key`);
    console.log('đã tạo:', JSON.stringify(chk.recordset));
  }
} finally {
  await pool.close();
}
