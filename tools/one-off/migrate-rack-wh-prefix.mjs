/** Chuyển các dãy kệ cũ ghi trần ("A1") sang dạng có tên kho ("F3:A1"). Chạy 1 lần. */
import { query } from '../../api/src/db.mjs';

const before = await query('SELECT user_id, code FROM swh.user_racks ORDER BY user_id, code');
console.log('trước:', JSON.stringify(before));

await query("UPDATE swh.user_racks SET code = 'F3:' + code WHERE CHARINDEX(':', code) = 0");

const after = await query('SELECT user_id, code FROM swh.user_racks ORDER BY user_id, code');
console.log('sau:', JSON.stringify(after));
process.exit(0);
