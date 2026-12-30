import sql from 'mssql';

import { config, useBiDatabase } from './config.mjs';

/**
 * Hai máy chủ SQL riêng biệt:
 * - getPool   : máy chủ ERP (đơn mua, phiếu nhận, kế hoạch...).
 * - getBiPool : máy chủ thứ hai chỉ chứa bảng tồn kho bi_stock.
 * Mỗi bên giữ một pool riêng, lỗi bên này không kéo bên kia.
 */

const buildAuth = (db) =>
  db.domain
    ? {
      authentication: {
        type: 'ntlm',
        options: { domain: db.domain, userName: db.user, password: db.password },
      },
    }
    : { user: db.user, password: db.password };

const makePool = (db) => new sql.ConnectionPool({
  server: db.server,
  port: db.port,
  database: db.database,
  encrypt: db.encrypt,
  trustServerCertificate: db.trustServerCertificate,
  options: db.options,
  pool: { max: 10, min: 2, idleTimeoutMillis: 5 * 60 * 1000 },
  ...buildAuth(db),
});

/**
 * Gắn chỗ nghe lỗi cho pool.
 *
 * Vì sao bắt buộc: pool là một EventEmitter của Node. Khi kết nối SQL Server bị rớt giữa
 * chừng (mạng chập, máy chủ SQL khởi động lại, proxy cắt kết nối rảnh), driver phát ra sự
 * kiện 'error'. Nếu không ai nghe, Node biến nó thành lỗi không bắt được và CẢ tiến trình
 * chết ngay — đúng kiểu "web đứng đột ngột" từng gặp. Chỉ cần một chỗ nghe là kết nối được
 * thay bằng kết nối mới, máy chủ vẫn chạy.
 */
const watchPool = (pool, label) => {
  pool.on('error', (error) => {
    console.warn(`[db] ${label} pool báo lỗi: ${error?.message ?? error}`);
  });
};


/* Tạo pool khi cần, giữ lại promise để mọi request dùng chung một lần bắt tay. */
const lazyPool = (db, label) => {
  let promise = null;
  const get = () => {
    if (!promise) {
      const pool = makePool(db);
      watchPool(pool, label);
      promise = pool.connect().catch((error) => {
        promise = null;
        throw error;
      });
    }
    return promise;
  };
  const close = async () => {
    const pool = await promise?.catch(() => null);
    promise = null;
    if (pool) await pool.close();
  };
  return { get, close };
};

const erp = lazyPool(config.db, 'ERP');
const bi = lazyPool(config.biDb, 'tồn kho');

const runOn = async (poolGetter, text, params = {}) => {
  const pool = await poolGetter();
  const request = pool.request();
  Object.entries(params).forEach(([key, value]) => {
    request.input(key, value ?? null);
  });
  const result = await request.query(text);
  return result.recordset ?? [];
};

export const getPool = erp.get;
export const closePool = erp.close;
export const getBiPool = bi.get;
export const closeBiPool = bi.close;

export const query = (text, params) => runOn(getPool, text, params);

/** Truy vấn trên máy chủ tồn kho. Chưa khai báo BI_DB_SERVER thì báo lỗi ngay, không chờ. */
export const biQuery = (text, params) => {
  if (!useBiDatabase) return Promise.reject(new Error('Chưa khai báo máy chủ tồn kho (BI_DB_SERVER)'));
  return runOn(getBiPool, text, params);
};

/**
 * Như biQuery nhưng trả TẤT CẢ các bảng kết quả (một câu SQL có nhiều SELECT).
 * Dùng cho script viết sẵn trả nhiều bảng một lượt, khỏi phải chạy lại phần nặng nhiều lần.
 */
export const biQueryAll = async (text, params = {}) => {
  if (!useBiDatabase) throw new Error('Chưa khai báo máy chủ tồn kho (BI_DB_SERVER)');
  const pool = await getBiPool();
  const request = pool.request();
  Object.entries(params).forEach(([key, value]) => {
    request.input(key, value ?? null);
  });
  const result = await request.query(text);
  return result.recordsets ?? [];
};

export const pingDatabase = async () => {
  await query('SELECT 1 AS ok');
  return true;
};

export const pingBiDatabase = async () => {
  await biQuery('SELECT 1 AS ok');
  return true;
};
