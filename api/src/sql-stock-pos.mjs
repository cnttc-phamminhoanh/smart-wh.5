/**
 * Câu SQL cho bảng "Cập nhật vị trí tồn kho": tồn kho theo lô của 5 kho
 * (101, 102, 122, 154, 306 — đúng phạm vi đồng bộ của SP prod_update_stock_wh_app),
 * kèm SỐ PHIẾU (PO ưu tiên → phiếu nhập kho → phiếu nhập khác), lý do nhập,
 * ngày nhập kho và nhà cung cấp.
 *
 * Chạy trên máy chủ BI (có bảng dbo.bi_stock), chứng từ lấy qua linked server [rds].
 * Kết quả 1 dòng / lô (lô nằm nhiều kho thì gộp, cột whs ghi "101,107").
 *
 * Tốc độ: mỗi lần gọi ERP ~0,25–0,6 giây (OPENQUERY chỉ nhận chuỗi ≤ 8000 ký tự nên phải
 * chia mã hàng thành nhiều nhóm) → toàn bảng ~35–55 giây. Vì vậy phía API giữ kết quả
 * trong bộ nhớ 10 phút, không hỏi lại ERP mỗi lần mở bảng.
 */
export const STOCK_POS_SQL = `
SET NOCOUNT ON;

/* 0) Năm kho đang đồng bộ lên bảng vị trí kệ (giống SP prod_update_stock_wh_app) */
DECLARE @wh TABLE (st_no varchar(8) PRIMARY KEY);
INSERT INTO @wh (st_no) VALUES
 ('101'),('102'),('122'),('154'),('306');

/* 0a) Map phế (đầu keo / ba via) → mã nhựa nguyên liệu gốc để truy PO gốc.
      Sửa ở đây khi đổi nhà cung cấp hoặc đổi mã nhựa.
      GEN = mã phế không ghi loại nhựa trong tên → tạm tính ABS. */
DECLARE @raw TABLE (mat varchar(3) PRIMARY KEY, raw_code varchar(50), raw_name nvarchar(120));
INSERT INTO @raw (mat, raw_code, raw_name) VALUES
 ('ABS', 'M45815T00002', N'ABS塑胶粒 - PMMA (nhựa ABS)'),
 ('PP',  'M45809T00001', N'PP胶料 W531A (nhựa PP)'),
 ('EVA', 'M53601W00029', N'胶料EVA 60 độ (nhựa EVA)'),
 ('GEN', 'M45815T00002', N'ABS (mặc định cho mã phế không ghi loại nhựa)');

/* 0b) Tên kho theo danh mục bas_st bên ERP */
IF OBJECT_ID('tempdb..#whn') IS NOT NULL DROP TABLE #whn;
SELECT x.st_no, x.st_name
INTO #whn
FROM OPENQUERY([rds], '
  SELECT st_no, st_name FROM erp_t8_gi.dbo.bas_st WITH (NOLOCK)
') x
WHERE x.st_no IN (SELECT st_no FROM @wh);

/* 1) Tồn kho: 1 dòng / lô / kho */
IF OBJECT_ID('tempdb..#s') IS NOT NULL DROP TABLE #s;
SELECT st.goods_no,
       LTRIM(RTRIM(ISNULL(st.made_lot,''))) AS made_lot,
       st.st_no,
       SUM(st.end_qty) AS qty,
       SUM(st.end_usd) AS usd,
       MAX(st.unit_no)         AS unit_no,
       MAX(st.goods_name)      AS goods_name,
       MAX(st.cust_style)      AS style,
       MAX(st.goods_type_desc) AS mat_type,
       MAX(st.made_lot_date)   AS lot_date
INTO #s
FROM bi_stock st WITH (NOLOCK)
JOIN @wh w ON w.st_no = st.st_no
WHERE st.end_qty > 0
GROUP BY st.goods_no, LTRIM(RTRIM(ISNULL(st.made_lot,''))), st.st_no;

/* 2) Chia mã hàng theo TỔNG ĐỘ DÀI chuỗi (OPENQUERY giới hạn 8000 ký tự).
      3800 ký tự mã hàng + phần khung câu lệnh ~2.100 ký tự vẫn nằm dưới 8000. */
IF OBJECT_ID('tempdb..#g') IS NOT NULL DROP TABLE #g;
;WITH d AS (SELECT DISTINCT goods_no FROM #s),
      r AS (SELECT goods_no,
                   SUM(LEN(goods_no) + 5) OVER (ORDER BY goods_no
                                                ROWS UNBOUNDED PRECEDING) AS c
            FROM d)
SELECT goods_no, CAST((c - 1) / 3800 AS int) AS grp
INTO #g
FROM r;

/* 2.1) Bảng tạm chứng từ */
IF OBJECT_ID('tempdb..#doc10') IS NOT NULL DROP TABLE #doc10;
CREATE TABLE #doc10 (
  goods_no varchar(50)   NOT NULL,
  made_lot varchar(100)  NOT NULL,
  kind     char(2)       NOT NULL,   -- PO / IN / OT
  doc_no   varchar(50)   NULL,
  doc_id   varchar(10)   NULL,
  doc_date datetime      NULL,
  su_no    varchar(30)   NULL,
  su_name  nvarchar(200) NULL,
  del_date datetime      NULL,
  doc_qty  float         NULL,
  doc_pri  float         NULL,
  doc_note nvarchar(300) NULL,
  doc_dept varchar(30)   NULL,
  doc_type varchar(10)   NULL
);

DECLARE @i int = 0, @imax int,
        @qt   char(1) = CHAR(39),
        @vals varchar(8000),
        @q    varchar(8000),
        @sql  varchar(max);

/* 2.2) MỘT lần gọi ERP cho cả 3 nguồn chứng từ (PO / nhập kho / nhập khác). */
SELECT @imax = ISNULL(MAX(grp), -1) FROM #g;

WHILE @i <= @imax
BEGIN
  SELECT @vals = STRING_AGG(CAST('(' + @qt + goods_no + @qt + ')' AS varchar(max)), ',')
  FROM #g WHERE grp = @i;

  SET @q =
      'WITH k AS (
         SELECT v.goods_no FROM (VALUES ' + @vals + ') v(goods_no)
       )
       SELECT b.goods_no, b.made_lot, ' + @qt + 'PO' + @qt + ' AS kind, o.sheet_no AS doc_no,
              CAST(o.sheet_id AS varchar(10)) AS doc_id,
              o1.sheet_date AS doc_date, o1.su_no, o1.su_name11 AS su_name,
              o.del_date, o.sheet_qty AS doc_qty, o.sheet_pri AS doc_pri,
              CAST(NULL AS nvarchar(300)) AS doc_note,
              CAST(NULL AS varchar(30))   AS doc_dept,
              CAST(NULL AS varchar(10))   AS doc_type
       FROM erp_t8_gi.dbo.pur_in2 b WITH (NOLOCK)
       JOIN k                           ON k.goods_no   = b.goods_no
       JOIN erp_t8_gi.dbo.pur_order2 o  WITH (NOLOCK) ON o.sheet_no  = b.pur_no AND o.sheet_id = b.pur_id
       JOIN erp_t8_gi.dbo.pur_order1 o1 WITH (NOLOCK) ON o1.sheet_no = o.sheet_no
       WHERE RTRIM(b.sheet_sta) = ' + @qt + '1' + @qt + ' AND b.pur_no IS NOT NULL

       UNION ALL
       SELECT b.goods_no, b.made_lot, ' + @qt + 'IN' + @qt + ', b.sheet_no,
              CAST(b.sheet_id AS varchar(10)),
              i1.sheet_date,
              CAST(NULL AS varchar(30)), CAST(NULL AS nvarchar(200)), CAST(NULL AS datetime),
              b.sheet_qty, b.sheet_pri,
              CAST(NULL AS nvarchar(300)), CAST(NULL AS varchar(30)), i1.sheet_type
       FROM erp_t8_gi.dbo.scm_in2 b WITH (NOLOCK)
       JOIN k                       ON k.goods_no   = b.goods_no
       JOIN erp_t8_gi.dbo.scm_in1 i1 WITH (NOLOCK) ON i1.sheet_no = b.sheet_no
       WHERE RTRIM(b.sheet_sta) = ' + @qt + '1' + @qt + '

       UNION ALL
       SELECT b.goods_no, b.made_lot, ' + @qt + 'OT' + @qt + ', b.sheet_no,
              CAST(b.sheet_id AS varchar(10)),
              i1.sheet_date,
              i1.su_no, CAST(NULL AS nvarchar(200)), CAST(NULL AS datetime),
              b.sheet_qty, CAST(NULL AS float),
              i1.rem, i1.dept_no, CAST(NULL AS varchar(10))
       FROM erp_t8_gi.dbo.scm_other_in2 b WITH (NOLOCK)
       JOIN k                             ON k.goods_no   = b.goods_no
       JOIN erp_t8_gi.dbo.scm_other_in1 i1 WITH (NOLOCK) ON i1.sheet_no = b.sheet_no
       WHERE RTRIM(b.sheet_sta) = ' + @qt + '1' + @qt;

  SET @sql =
      'INSERT INTO #doc10 (goods_no, made_lot, kind, doc_no, doc_id, doc_date, su_no, su_name,
                           del_date, doc_qty, doc_pri, doc_note, doc_dept, doc_type)
       SELECT x.goods_no,
              LTRIM(RTRIM(ISNULL(x.made_lot,' + @qt + @qt + '))), x.kind, x.doc_no, x.doc_id,
              x.doc_date, x.su_no, x.su_name, x.del_date, x.doc_qty, x.doc_pri,
              x.doc_note, x.doc_dept, x.doc_type
       FROM OPENQUERY([rds], ' + @qt + REPLACE(@q, @qt, @qt + @qt) + @qt + ') x;';

  EXEC (@sql);
  SET @i += 1;
END

/* 3) PO GẦN NHẤT của từng mã hàng — chỉ kéo cho mã thật sự cần:
      NPL (không phải TP/BTP) mà lô không tìm ra PO đúng lô, cộng 3 mã nhựa gốc của phế. */
IF OBJECT_ID('tempdb..#pgoc10') IS NOT NULL DROP TABLE #pgoc10;
CREATE TABLE #pgoc10 (
  goods_no varchar(50)   NOT NULL,
  po_no    varchar(50)   NULL,
  po_date  datetime      NULL,
  su_name  nvarchar(200) NULL,
  rn       int           NULL
);

IF OBJECT_ID('tempdb..#need') IS NOT NULL DROP TABLE #need;
;WITH n AS (
  SELECT DISTINCT s.goods_no
  FROM #s s
  WHERE NOT (s.goods_no LIKE 'F[0-9]%' OR s.goods_no LIKE 'S1%' OR s.goods_no LIKE 'SH%'
             OR s.goods_no LIKE 'SN%' OR s.goods_no LIKE 'SS%' OR s.goods_no LIKE 'SC%'
             OR s.goods_no LIKE 'J1%' OR s.goods_no LIKE 'J4%')
    AND NOT EXISTS (SELECT 1 FROM #doc10 d
                    WHERE d.kind = 'PO' AND d.goods_no = s.goods_no
                      AND d.made_lot = LTRIM(RTRIM(ISNULL(s.made_lot,''))))
), nr AS (
  SELECT goods_no, SUM(LEN(goods_no) + 5) OVER (ORDER BY goods_no
                                               ROWS UNBOUNDED PRECEDING) AS c
  FROM n
)
SELECT goods_no, CAST((c - 1) / 5000 AS int) AS grp
INTO #need
FROM nr;

INSERT INTO #need (goods_no, grp)
SELECT r.raw_code, 999
FROM @raw r
WHERE NOT EXISTS (SELECT 1 FROM #need n WHERE n.goods_no = r.raw_code);

SET @i = 0;
SELECT @imax = ISNULL(MAX(grp), -1) FROM #need;
WHILE @i <= @imax
BEGIN
  DECLARE @list varchar(8000);
  SELECT @list = STRING_AGG(CAST(@qt + goods_no + @qt AS varchar(max)), ',')
  FROM #need WHERE grp = @i;

  SET @q =
      'SELECT * FROM (
         SELECT o.goods_no, o.sheet_no AS po_no, o1.sheet_date AS po_date,
                o1.su_name11 AS su_name,
                ROW_NUMBER() OVER (PARTITION BY o.goods_no
                                   ORDER BY o1.sheet_date DESC, o.sheet_no DESC) AS rn
         FROM erp_t8_gi.dbo.pur_order2 o WITH (NOLOCK)
         JOIN erp_t8_gi.dbo.pur_order1 o1 WITH (NOLOCK) ON o1.sheet_no = o.sheet_no
         WHERE o.goods_no IN (' + @list + ')
       ) t WHERE t.rn = 1';

  SET @sql =
      'INSERT INTO #pgoc10 (goods_no, po_no, po_date, su_name, rn)
       SELECT x.goods_no, x.po_no, x.po_date, x.su_name, x.rn
       FROM OPENQUERY([rds], ' + @qt + REPLACE(@q, @qt, @qt + @qt) + @qt + ') x;';

  EXEC (@sql);
  SET @i += 1;
END

/* 4) Tách 1 DÒNG / LÔ / KHO: lô nằm nhiều kho thì ra nhiều dòng, mỗi dòng đúng số lượng
      của kho đó (trước đây gộp thành "101,107" nên số lượng bị cộng dồn).
      Số phiếu chọn theo thứ tự: PO → phiếu nhập kho (TP/BTP) → phiếu nhập khác. */
;WITH lot AS (
  SELECT s.goods_no, s.made_lot, s.st_no,
         s.qty, s.usd, s.unit_no, s.goods_name, s.style, s.lot_date,
         1 AS wh_count,
         s.st_no AS whs,
         ISNULL(w.st_name, s.st_no) AS wh_names,
         CASE WHEN s.mat_type LIKE N'%半成品%' OR s.mat_type LIKE N'%裁片%'
                   OR s.mat_type LIKE N'%加工料%'
                   OR s.goods_no LIKE 'F[0-9]%' OR s.goods_no LIKE 'S1%' OR s.goods_no LIKE 'SH%'
                   OR s.goods_no LIKE 'SN%' OR s.goods_no LIKE 'SS%' OR s.goods_no LIKE 'SC%'
                   OR s.goods_no LIKE 'J1%' OR s.goods_no LIKE 'J4%'
              THEN 1 ELSE 0 END AS is_tp,
         CASE WHEN s.goods_name LIKE N'%退本厂卖废料%' OR s.goods_name LIKE N'%退客人%'
                   OR s.goods_no LIKE 'M45818X%' OR s.goods_no LIKE 'M45819X%'
              THEN 1 ELSE 0 END AS is_phe,
         CASE WHEN s.goods_name LIKE N'%ABS%' THEN 'ABS'
              WHEN s.goods_name LIKE N'%EVA%' THEN 'EVA'
              WHEN s.goods_name LIKE N'%PP%'  THEN 'PP'
         END AS mat_key
  FROM #s s
  LEFT JOIN #whn w ON w.st_no = s.st_no
), po AS (
  SELECT goods_no, made_lot,
         STUFF((SELECT DISTINCT ',' + d2.doc_no FROM #doc10 d2
                WHERE d2.goods_no = d.goods_no AND d2.made_lot = d.made_lot AND d2.kind = 'PO'
                FOR XML PATH('')), 1, 1, '') AS po_no,
         STUFF((SELECT DISTINCT ',' + d2.doc_no + '/' + ISNULL(d2.doc_id, '') FROM #doc10 d2
                WHERE d2.goods_no = d.goods_no AND d2.made_lot = d.made_lot AND d2.kind = 'PO'
                FOR XML PATH('')), 1, 1, '') AS po_ref,
         MIN(doc_date) AS po_date, MAX(su_no) AS su_no, MAX(su_name) AS su_name,
         MIN(del_date) AS del_date
  FROM #doc10 d WHERE kind = 'PO' GROUP BY goods_no, made_lot
), inn AS (
  SELECT goods_no, made_lot,
         STUFF((SELECT DISTINCT ',' + d2.doc_no FROM #doc10 d2
                WHERE d2.goods_no = d.goods_no AND d2.made_lot = d.made_lot AND d2.kind = 'IN'
                FOR XML PATH('')), 1, 1, '') AS in_no,
         STUFF((SELECT DISTINCT ',' + d2.doc_no + '/' + ISNULL(d2.doc_id, '') FROM #doc10 d2
                WHERE d2.goods_no = d.goods_no AND d2.made_lot = d.made_lot AND d2.kind = 'IN'
                FOR XML PATH('')), 1, 1, '') AS in_ref,
         MIN(doc_date) AS in_date
  FROM #doc10 d WHERE kind = 'IN' GROUP BY goods_no, made_lot
), oth AS (
  SELECT goods_no, made_lot,
         STUFF((SELECT DISTINCT ',' + d2.doc_no FROM #doc10 d2
                WHERE d2.goods_no = d.goods_no AND d2.made_lot = d.made_lot AND d2.kind = 'OT'
                FOR XML PATH('')), 1, 1, '') AS ot_no,
         STUFF((SELECT DISTINCT ',' + d2.doc_no + '/' + ISNULL(d2.doc_id, '') FROM #doc10 d2
                WHERE d2.goods_no = d.goods_no AND d2.made_lot = d.made_lot AND d2.kind = 'OT'
                FOR XML PATH('')), 1, 1, '') AS ot_ref,
         MIN(doc_date) AS ot_date,
         MAX(doc_dept) AS ot_dept,
         MAX(doc_note) AS ot_note,
         MAX(CASE WHEN doc_note LIKE N'%退仓%' OR doc_note LIKE N'%TRẢ LẠI KHO%'
                    OR doc_note LIKE N'%sửa%mã%' OR doc_note LIKE N'%sửa thành%'
                    OR doc_note LIKE N'%退%'
                  THEN 1 ELSE 0 END) AS is_return
  FROM #doc10 d WHERE kind = 'OT' GROUP BY goods_no, made_lot
), goc AS (
  SELECT goods_no, po_no, po_date, su_name FROM #pgoc10 WHERE rn = 1
), inkho AS (
  SELECT goods_no, doc_no, doc_date,
         ROW_NUMBER() OVER (PARTITION BY goods_no ORDER BY doc_date DESC, doc_no DESC) AS rn
  FROM #doc10 WHERE kind = 'IN'
)
SELECT l.goods_no AS mat_no,
       l.goods_name AS mat_name,
       l.style,
       l.made_lot AS mat_lot,
       l.whs,
       l.wh_names AS wh_name,
       l.wh_count,
       l.qty,
       l.unit_no AS unit,
       CASE WHEN l.is_phe = 1 THEN N'PHẾ'
            WHEN l.is_tp = 1 THEN N'TP/BTP' ELSE N'NPL' END AS loai_hang,
       l.usd,
       /* SỐ PHIẾU: PO trước, TP/BTP dùng phiếu nhập kho, còn lại dùng phiếu nhập khác.
          Dạng "POV251222049/1" = số phiếu / số dòng (sheet_id). */
       CASE WHEN l.is_phe = 1 AND ISNULL(p.po_no, '') = '' THEN COALESCE(o.ot_ref, n.in_ref)
            WHEN l.is_tp = 1 THEN COALESCE(n.in_ref, o.ot_ref, p.po_ref)
            WHEN p.po_ref IS NOT NULL THEN p.po_ref
            WHEN n.in_ref IS NOT NULL THEN n.in_ref
            ELSE o.ot_ref END AS so_phieu,
       CASE WHEN l.is_phe = 1 THEN N'NHẬP KHÁC'
            WHEN l.is_tp = 1 THEN N'NHẬP KHO'
            WHEN p.po_ref IS NOT NULL THEN N'PO'
            WHEN n.in_ref IS NOT NULL THEN N'NHẬP KHO'
            WHEN o.ot_ref IS NOT NULL THEN N'NHẬP KHÁC'
            ELSE N'' END AS phieu_kind,
       /* Lý do nhập: chỉ có ở phiếu nhập khác (hàng hoàn thành trả lại kho, QA/QC trả, sửa mã...). */
       CASE WHEN p.po_ref IS NULL OR l.is_tp = 1 THEN o.ot_note END AS ly_do,
       /* Ngày nhập kho: lấy ngày phiếu nhập (kho / khác), không có phiếu nhập thì lấy ngày PO. */
       CAST(COALESCE(n.in_date, o.ot_date, p.po_date, l.lot_date) AS date) AS ngay_nhap,
       COALESCE(p.su_name, rp.su_name, CASE WHEN p.po_no IS NULL THEN g.su_name END) AS nha_cung_cap,
       /* PO gốc: phế truy về PO nhựa nguyên liệu; NPL thiếu PO đúng lô thì lấy PO gần nhất cùng mã. */
       CASE WHEN l.is_phe = 1 AND rp.po_no IS NOT NULL
                 THEN rp.po_no + N' · ' + CONVERT(varchar(10), rp.po_date, 103)
                      + CASE WHEN rm.mat = 'GEN'
                             THEN N' (nhựa gốc ABS — mã phế không ghi loại)'
                             ELSE N' (nhựa gốc ' + rm.mat + N': ' + rm.raw_code + N')' END
            WHEN l.is_phe = 1 AND rm.raw_code IS NOT NULL
                 THEN N'chưa có PO cho nhựa ' + rm.mat + N' (' + rm.raw_code + N')'
            WHEN l.is_phe = 1
                 THEN N'⚠ tên mã phế chưa ghi loại nhựa'
            WHEN p.po_no IS NULL AND g.po_no IS NOT NULL
                 THEN g.po_no + N' · ' + CONVERT(varchar(10), g.po_date, 103)
            WHEN p.po_no IS NOT NULL THEN N''
            WHEN o.is_return = 1 THEN N'hàng trả về kho — không phát sinh mua'
            WHEN l.is_tp = 1 THEN N''
            ELSE N'⚠ không tìm thấy PO nào' END AS po_goc
FROM lot l
LEFT JOIN po    p ON p.goods_no = l.goods_no AND p.made_lot = l.made_lot
LEFT JOIN inn   n ON n.goods_no = l.goods_no AND n.made_lot = l.made_lot
LEFT JOIN oth   o ON o.goods_no = l.goods_no AND o.made_lot = l.made_lot
LEFT JOIN goc   g ON g.goods_no = l.goods_no
LEFT JOIN inkho k ON k.goods_no = l.goods_no AND k.rn = 1
LEFT JOIN @raw  rm ON rm.mat = ISNULL(l.mat_key, 'GEN')
LEFT JOIN #pgoc10 rp ON rp.goods_no = rm.raw_code AND rp.rn = 1
ORDER BY l.usd DESC;

DROP TABLE IF EXISTS #s; DROP TABLE IF EXISTS #g; DROP TABLE IF EXISTS #doc10;
DROP TABLE IF EXISTS #pgoc10; DROP TABLE IF EXISTS #need; DROP TABLE IF EXISTS #whn;
`.trim();
