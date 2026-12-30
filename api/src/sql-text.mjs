/**
 * Câu SQL nghiệp vụ để chung trong code — deploy không phải chép file .sql lên server.
 *
 * Trước đây hai câu này nằm ở api/sql/*.sql (không đưa lên git). Nay để ngay trong code
 * cho gọn khâu triển khai; sửa câu SQL thì sửa tại đây rồi chạy lại API.
 */

/**
 * Câu SQL danh sách PO — 30 ngày trước và 30 ngày sau hôm nay.
 *
 * Bản 12/2026 (theo câu SQL điều chỉnh của khách):
 * - Gộp theo dòng PO (po_no + po_id + mat_no): mỗi PO chỉ còn 1 dòng dù có nhiều phiếu
 *   báo giao. Số nhận / số FOC / số lỗi / tiền USD đều là tổng (sum) của các phiếu đó,
 *   nên cột số không còn bị nhân đôi như bản cũ (bản cũ không gộp, mỗi phiếu 1 dòng).
 * - Ngày hẹn trả NCC lấy `o.su_del_date` (bản cũ lấy `o.del_date`); cửa sổ 30 ngày
 *   vẫn tính theo `o.del_date` trong WHERE.
 * - `gap_pmc_day` giữ nguyên tên gốc; API đổi sang `gap_pmc_date` cho trùng cột trên UI.
 * - Đã bỏ ORDER BY ở cuối: API tự sắp xếp và phân trang.
 * - 30/12/2026: bỏ điều kiện `(n.adj_result <> 2 or n.adj_result is null)` để dòng PO bị
 *   IQC đánh lỗi vẫn hiện trong danh sách (trước đây bị lọc mất cả dòng). Bù lại, thêm cột
 *   `iqc_result` (0 chưa kiểm / 1 đạt / 2 không đạt / 3 miễn kiểm) để chip trạng thái nói rõ
 *   kết quả, và cột `fail_qty` đã có để biết số hàng trả lại.
 * - 30/12/2026 (tiếp): pur_notice2 là phiếu tạm nhập kiêm phiếu kiểm IQC. Chỉ phiếu đã xác
 *   nhận (`n.sheet_sta = '1'`) mới tính vào SL tạm nhập / SL FOC / tiền USD; phần chưa xác
 *   nhận gom vào `pending_rcv_qty` để UI nhắc. Thêm `qc_pending` (phiếu đã xác nhận mà QC
 *   chưa đồng ý, `sheet_sta1 <> 1`) và trạng thái 'Cho xac nhan phieu' khi có phiếu nhưng
 *   chưa xác nhận phiếu nào. Xếp hạng ngày giao đứng trước 'chưa về' để 3 nhánh ngày chạy được.
 */
export const PO_LIST_SQL = `
select
  o1.check_date as po_date, o.sheet_no as po_no, o.sheet_id as po_id,
  o.goods_no as mat_no, g.goods_name as mat_name, gt.goods_type as mat_type, gt.goods_type_desc as mat_type_desc,
  /* pur_notice = phiếu tạm nhập, đồng thời là phiếu kiểm IQC (1 bảng, 2 việc).
     Chỉ phiếu đã xác nhận (n.sheet_sta = '1') mới tính là hàng đã về; phiếu còn ở
     trạng thái '0' (chưa xác nhận) tách riêng ra cột pending_rcv_qty để UI nhắc. */
  o.sheet_qty as po_qty,
  sum(case when isnull(n.sheet_sta, '0') = '1' then n.sheet_qty else 0 end) as temp_rcv_qty,
  sum(case when isnull(n.sheet_sta, '0') = '1' then n.sheet_qty1 else 0 end) as temp_foc_qty,
  sum(case when isnull(n.sheet_sta, '0') <> '1' then n.sheet_qty else 0 end) as pending_rcv_qty,
  max(n1.sheet_date) as temp_rcv_date,
  o.su_del_date as su_reply_date,
  datediff(day, o.su_del_date, isnull(max(n1.sheet_date), getdate())) as late_date,
  p.req_date as pmc_date,
  datediff(day, p.req_date, max(n1.sheet_date)) as gap_pmc_day,
  sum(n.return_qty) as fail_qty,
  sum(n.return_qty1) as fail_foc_qty,
  sum(n.return_qty) + sum(n.return_qty1) as total_fail_qty,
  case when sum(n.sheet_qty) > 0 then (sum(n.return_qty) / sum(n.sheet_qty)) * 100 else 0 end as r_fail_qty,
  case when sum(n.sheet_qty1) > 0 then (sum(n.return_qty) / sum(n.sheet_qty1)) * 100 else 0 end as r_fail_foc_qty,
  case when (sum(n.sheet_qty) + sum(n.sheet_qty1)) > 0
       then ((sum(n.return_qty) + sum(n.return_qty1)) / (sum(n.sheet_qty) + sum(n.sheet_qty1))) * 100
       else 0 end as r_total_fail_qty,
  /* Kết quả IQC của dòng PO, chỉ xét các phiếu tạm nhập ĐÃ XÁC NHẬN
     (sheet_sta = '1'): 0 = chưa kiểm, 1 = đạt, 2 = không đạt (hàng lỗi / trả NCC),
     3 = miễn kiểm. Nhiều phiếu lệch kết quả thì ưu tiên cái xấu nhất:
     không đạt > miễn kiểm > đạt > chưa kiểm. Chưa xác nhận phiếu nào → null. */
  case
    when max(n.sheet_no) is null then null
    when sum(case when isnull(n.sheet_sta, '0') = '1' then 1 else 0 end) = 0 then null
    when sum(case when isnull(n.sheet_sta, '0') = '1'
                   and isnull(cast(n.adj_result as int), 0) = 2 then 1 else 0 end) > 0 then 2
    when sum(case when isnull(n.sheet_sta, '0') = '1'
                   and isnull(cast(n.adj_result as int), 0) = 3 then 1 else 0 end) > 0 then 3
    when sum(case when isnull(n.sheet_sta, '0') = '1'
                   and isnull(cast(n.adj_result as int), 0) = 1 then 1 else 0 end) > 0 then 1
    else 0
  end as iqc_result,
  /* Số dòng phiếu đã xác nhận mà QC CHƯA đồng ý (sheet_sta1 <> 1): dùng để chip
     'Đạt' hiện thành 'Đạt · chờ QC duyệt'. */
  sum(case when isnull(n.sheet_sta, '0') = '1'
             and isnull(cast(n.sheet_sta1 as int), 0) <> 1 then 1 else 0 end) as qc_pending,
  /* Trạng thái dòng PO. Thứ tự nhánh quan trọng:
     1) có phiếu tạm nhập:
        - chưa xác nhận phiếu nào (sheet_sta <> '1') → 'Cho xac nhan phieu'
        - đã có phiếu xác nhận → 'Kiểm IQC' (chip hiện tiếp kết quả iqc_result)
     2) chưa có phiếu → so ngày NCC hẹn giao (o.su_del_date) với hôm nay:
        quá hạn → 'Lô hàng trễ hẹn'; đúng hôm nay → 'về hôm nay';
        1–3 ngày tới → 'sắp về'; chưa có ngày hẹn hoặc còn xa → 'chưa về nhà máy'.
     Bản trước để nhánh 'chưa về' đứng trước nên các nhánh ngày không bao giờ chạy. */
  case
    when max(n.sheet_no) is not null then
      case when sum(case when isnull(n.sheet_sta, '0') = '1' then 1 else 0 end) = 0
           then 'Cho xac nhan phieu'
           else N'Kiểm IQC' end
    when datediff(day, o.su_del_date, getdate()) > 0 then 'Lo hang tre hen'
    when datediff(day, o.su_del_date, getdate()) = 0 then 'Lo hang du kien ve hom nay'
    when datediff(day, o.su_del_date, getdate()) between -3 and -1 then 'Lo hang du kien sap ve'
    else 'Hang chua ve nha may'
  end as status_po,
  (avg(n.sheet_pri) * sum(case when isnull(n.sheet_sta, '0') = '1' then n.sheet_qty else 0 end)
     * c.cur_rate) / c2.cur_rate as temp_rcv_usd,
  o.unit_no as po_unit_no, n.unit_no as temp_rcv_unit_no
from pur_order2 o with (nolock)
inner join pur_order1 o1 with(nolock) on o.sheet_no = o1.sheet_no
inner join bas_goods g with(nolock) on g.goods_no = o.goods_no
inner join bas_goods_type gt with(nolock) on gt.goods_type = g.goods_type
left join pur_notice2 n with(nolock) on n.pur_no = o.sheet_no and n.pur_id = o.sheet_id
left join pur_notice1 n1 with(nolock) on n1.sheet_no = n.sheet_no
left join pur_in2 i with(nolock) on i.notice_no = n.sheet_no and i.notice_id = n.sheet_id
left join pur_in1 i1 with(nolock) on i.sheet_no = i1.sheet_no
left join pur_plan2 p with(nolock) on p.sheet_no = o.plan_no and p.sheet_id = o.plan_id
left join pur_plan1 p1 with(nolock) on p1.sheet_no = p.sheet_no
left join bas_cur_acc c with(nolock) on c.cur_code = o1.cur_no and c.acc_period = FORMAT(CAST(o1.sheet_date AS DATE), 'yyyyMM')
left join bas_cur_acc c2 with(nolock) on c2.cur_code = 'USD' and c2.acc_period = FORMAT(CAST(o1.sheet_date AS DATE), 'yyyyMM')
where
  i.sheet_no is null
  and o.close_sw = 0
  and datediff(day, o.del_date, getdate()) between -30 and 30
  and o.sheet_sta = 1
  and o1.close_sw = 0
  and p.close_sw = 0
  and p1.close_sw = 0
  and left (o.goods_no, 1) <> 'N'
group by
  o1.check_date, o.sheet_no, o.sheet_id, o.goods_no, g.goods_name,
  gt.goods_type, gt.goods_type_desc, o.sheet_qty, o.su_del_date, p.req_date,
  c.cur_rate, c2.cur_rate, o.unit_no, n.unit_no
`.trim();

/**
 * Câu SQL "Chi tiết nhập hàng" cho dashboard — 6 tháng gần nhất (tính theo ngày nhập),
 * chỉ các mã hàng M1–M6, chỉ phiếu báo giao còn mở.
 *
 * Ghi chú khi tích hợp:
 * - Thêm cột `po_no` (o.sheet_no) mà câu gốc không có: bảng chi tiết trên UI có cột PO,
 *   và biểu đồ "PO nhận theo tháng" cần đếm số PO khác nhau nên phải giữ lại khoá này.
 * - Giữ `sheet_qty` + `unit_no` để hiện số lượng nhận dưới ngày nhập (câu gốc không có).
 * - Thêm `amount` (Amount USD) đúng công thức quy đổi của khách, kèm 2 join bas_cur_acc.
 * - Chỉ lấy phiếu tạm nhập / dòng đã xác nhận: n1.sheet_sta = '1' và n.sheet_sta = '1'
 *   (điều kiện khách bổ sung ở bản mới nhất — nhờ vậy dòng đã điều chỉnh không còn bị cộng).
 * - Không đổi điều kiện lọc nào khác so với câu gốc của khách.
 * - Mốc "PO sớm": nhận trước ngày NCC hẹn giao từ 3 ngày trở lên (đổi từ 7 ngày, 18/12/2026,
 *   để khớp với thẻ KPI "Giao sớm (6 tháng)" cũng dùng mốc 3 ngày).
 */
export const RECEIPT_DETAIL_SQL = `
select
  n.def02 as style,
  gt.goods_type_desc as mat_type,
  o.goods_no as mat_no,
  g.goods_name as mat_name,
  p.req_date as pmc_date,
  o.del_date as supply_date,
  n1.sheet_date as rcv_date,
  n.sheet_qty as qty,
  n.unit_no as unit,
  case when datediff(day, o.del_date, isnull(n1.sheet_date, getdate())) <= -3 then N'PO sớm'
       when datediff(day, o.del_date, isnull(n1.sheet_date, getdate())) > 0   then N'Trễ'
       else N'Bình thường' end as status,
  datediff(day, p.req_date, n1.sheet_date) as gap_days,
  n.sheet_qty * n.sheet_pri * c.cur_rate / nullif(c2.cur_rate, 0) as amount,
  o.sheet_no as po_no
from pur_notice2 n with (nolock)
inner join pur_notice1 n1 with (nolock) on n1.sheet_no = n.sheet_no
inner join pur_order2 o with (nolock) on n.pur_no = o.sheet_no and n.pur_id = o.sheet_id
inner join pur_order1 o1 with (nolock) on o.sheet_no = o1.sheet_no
inner join pur_plan2 p with (nolock) on p.sheet_no = o.plan_no and p.sheet_id = o.plan_id
inner join pur_plan1 p1 with (nolock) on p1.sheet_no = p.sheet_no
inner join bas_goods g with (nolock) on g.goods_no = o.goods_no
inner join bas_goods_type gt with (nolock) on gt.goods_type = g.goods_type
left join bas_cur_acc c with (nolock) on c.cur_code = o1.cur_no
  and c.acc_period = convert(char(6), o1.sheet_date, 112)
left join bas_cur_acc c2 with (nolock) on c2.cur_code = 'USD'
  and c2.acc_period = convert(char(6), o1.sheet_date, 112)
where p.close_sw = 0 and p1.close_sw = 0
  and n1.sheet_date >= DATEADD(MONTH, DATEDIFF(MONTH, 0, GETDATE()) - 5, 0)
  and n1.sheet_date <  DATEADD(MONTH, DATEDIFF(MONTH, 0, GETDATE()) + 1, 0)
  and left(o.goods_no, 2) in ('M1', 'M2', 'M3', 'M4', 'M5', 'M6')
  and n.sheet_no is not null
  and n1.sheet_sta = '1' and n.sheet_sta = '1'
`.trim();

/**
 * Câu SQL tồn kho dùng cho bảng chi tiết của 2 thẻ KPI "tổng giá trị tồn kho" và
 * "tồn kho hơn 1 tháng" (bảng "Chi tiết tồn kho" trên dashboard dùng STOCK_DETAIL_SQL ở dưới).
 *
 * - Lấy cả kho 101 và 122 (hàng đã nhận nhưng chưa chuyển sang 101 vẫn tính là tồn).
 * - Mốc ngày `wh_date` = ngày nhập kho chính thức SỚM NHẤT trên phiếu nhận mua
 *   (pur_in1 + pur_in2, phiếu đã xác nhận) qua linked server [rds]; lô chưa có phiếu
 *   nhận thì lấy stock_in_date như câu SQL của khách.
 * - Mã hàng hỏi [rds] theo lô 300 mã một lần (OPENQUERY không nhận chuỗi quá dài).
 *
 * Tham số:
 * - matGroupsOnly: chỉ lấy NPL M1–M6 (dashboard) hay mọi nhóm hàng (thẻ KPI).
 * - yearOffset   : giữ hàng nhập từ ngày 1/1 của (năm nay − yearOffset) trở đi.
 */
const stockLotsSql = ({ matGroupsOnly = true, yearOffset = 5 } = {}) => `
SET NOCOUNT ON;
DROP TABLE IF EXISTS #stock; DROP TABLE IF EXISTS #goods; DROP TABLE IF EXISTS #pin;

SELECT st.st_no, st.cust_style, st.made_lot, st.goods_type_desc, st.goods_no, st.goods_name,
       st.end_qty, st.end_usd, st.stock_in_date, st.unit_no, st.made_lot_date,
       CAST(N'' AS nvarchar(300)) AS reason_dl
INTO #stock
FROM bi_stock st WITH (NOLOCK)
WHERE st.st_no IN ('101','122') AND st.end_qty > 0${matGroupsOnly ? `
  AND st.goods_no LIKE 'M[1-6]%'` : ''};

/* "Lý do tồn" (reason_dl) nằm ở bảng bi_stock_reason. Tài khoản ứng dụng chưa được cấp
   quyền đọc bảng này thì bỏ qua, cột để trống — không làm hỏng cả bảng tồn kho. */
IF HAS_PERMS_BY_NAME(DB_NAME() + '.dbo.bi_stock_reason', 'OBJECT', 'SELECT') = 1
BEGIN
  EXEC sys.sp_executesql N'
    UPDATE s SET s.reason_dl = LTRIM(RTRIM(ISNULL(r.reason_dl, N'''')))
    FROM #stock s
    JOIN dbo.bi_stock_reason r WITH (NOLOCK)
      ON r.goods_no = s.goods_no AND r.made_lot = s.made_lot';
END

SELECT goods_no, (ROW_NUMBER() OVER (ORDER BY goods_no) - 1) / 300 AS grp
INTO #goods
FROM (SELECT DISTINCT goods_no FROM #stock) d;

DECLARE @g int = 0, @gmax int;
SELECT @gmax = ISNULL(MAX(grp), -1) FROM #goods;
CREATE TABLE #pin (goods_no nvarchar(50) NOT NULL, made_lot nvarchar(100) NULL, pin_date datetime NOT NULL);

DECLARE @list nvarchar(max), @sql nvarchar(max);
WHILE @g <= @gmax
BEGIN
  SELECT @list = STRING_AGG(CAST('''''' + goods_no + '''''' AS nvarchar(max)), ',')
  FROM #goods WHERE grp = @g;
  SET @sql = N'
  INSERT INTO #pin (goods_no, made_lot, pin_date)
  SELECT goods_no, made_lot, pin_date
  FROM OPENQUERY([rds], ''
      SELECT b.goods_no, b.made_lot, MIN(a.sheet_date) AS pin_date
      FROM erp_t8_gi.dbo.pur_in2 b WITH (NOLOCK)
      JOIN erp_t8_gi.dbo.pur_in1 a WITH (NOLOCK) ON a.sheet_no = b.sheet_no
      WHERE a.sheet_sta = ''''1'''' AND b.sheet_sta = ''''1''''
        AND (b.sheet_qty <> 0 OR b.sheet_qty1 <> 0)
        AND b.goods_no IN (' + @list + N')
      GROUP BY b.goods_no, b.made_lot'')';
  EXEC sys.sp_executesql @sql;
  SET @g += 1;
END
CREATE CLUSTERED INDEX ix_pin ON #pin (goods_no, made_lot);

SELECT s.cust_style          AS style,
       s.made_lot            AS mat_lot,
       s.goods_type_desc     AS mat_type,
       s.goods_no            AS mat_no,
       s.goods_name          AS mat_name,
       s.st_no               AS st_no,
       s.unit_no             AS unit_no,
       /* Ngày nhập kho: ưu tiên ngày phiếu nhận; lô CHƯA có phiếu nhận thì lấy ngày nhập kho
          ghi trong sổ tồn — đúng cách tính của thẻ KPI "tồn hơn 1 tháng" (trước đây để trống
          nên các lô này bị bảng chi tiết bỏ sót, lệch vài trăm USD). */
       x.wh_date             AS po_wh_date,
       CASE WHEN p.pin_date IS NULL THEN 1 ELSE 0 END AS no_pin,
       DATEDIFF(DAY, x.wh_date, GETDATE()) AS stock_days,
       /* Tuổi lô tính từ ngày tạo lô (made_lot_date) — khác ngày nhập kho chính thức. */
       s.made_lot_date       AS lot_date,
       DATEDIFF(DAY, s.made_lot_date, GETDATE()) AS lot_age_days,
       CASE WHEN x.wh_date < DATEADD(DAY, -30, GETDATE()) THEN 1 ELSE 0 END AS is_aged,
       s.reason_dl           AS reason_dl,
       s.end_qty             AS stock_qty,
       s.end_usd             AS stock_usd,
       LEFT(s.goods_no, 2)   AS mat_group,
       YEAR(p.pin_date)      AS wh_year
FROM #stock s
LEFT JOIN #pin p ON p.goods_no = s.goods_no AND p.made_lot = s.made_lot
CROSS APPLY (SELECT COALESCE(p.pin_date, s.stock_in_date) AS wh_date) x
/* Theo câu SQL gốc: giữ cả lô chưa tìm được ngày nhập kho, và các lô nhập từ
   ngày 1/1 của (năm nay − yearOffset) trở đi. */
WHERE x.wh_date >= DATEFROMPARTS(YEAR(GETDATE()) - ${yearOffset}, 1, 1);

DROP TABLE IF EXISTS #stock; DROP TABLE IF EXISTS #goods; DROP TABLE IF EXISTS #pin;
`.trim();

/**
 * Bảng chi tiết của 2 thẻ KPI "tổng giá trị tồn kho" và "tồn kho hơn 1 tháng":
 * cùng cách tính với KPI_SUMMARY_SQL (101 + 122, mọi nhóm hàng, mốc ngày nhập chính thức,
 * 4 năm gần nhất) nên cộng cột tiền của bảng ra đúng số trên thẻ.
 */
export const STOCK_ALL_LOTS_SQL = stockLotsSql({ matGroupsOnly: false, yearOffset: 3 });

/**
 * Bảng "Chi tiết tồn kho" trên dashboard — bản mới của khách (gửi 18/12/2026).
 *
 * Khác bản cũ (chỉ kho 101 + 122):
 * - Lấy thêm kho 154 (hàng IQC FAIL đang giữ) → danh sách tồn đủ 3 kho.
 * - Cửa sổ 5 năm, và GIỮ cả lô chưa xác định được ngày nhập kho (bản cũ loại bỏ).
 * - Mốc "ngày nhập kho": kho 154 dùng ngày tồn trong sổ (stock_in_date, thiếu thì ngày tạo lô);
 *   kho 101/122 dùng ngày phiếu nhận mua SỚM NHẤT; lô chưa có phiếu nhận thì để trống (dấu *).
 * - "Lý do tồn": kho 154 lấy giải pháp xử lý trên phiếu thông báo mua hàng MỚI NHẤT
 *   (pur_notice2.def39 → tên trong bas_base_code, code_type = '105'); 101/122 lấy bi_stock_reason.
 *
 * Vẫn trả thêm end_usd / is_aged / wh_year vì giao diện cần cột tiền và biểu đồ theo năm.
 */
export const STOCK_DETAIL_SQL = `
SET NOCOUNT ON;
DROP TABLE IF EXISTS #stock; DROP TABLE IF EXISTS #goods; DROP TABLE IF EXISTS #pin; DROP TABLE IF EXISTS #sol;

CREATE TABLE #sol (
  goods_no varchar(50) COLLATE DATABASE_DEFAULT NOT NULL,
  made_lot varchar(100) COLLATE DATABASE_DEFAULT NULL,
  solution nvarchar(400) COLLATE DATABASE_DEFAULT NULL
);

/* 0. Giải pháp xử lý lô hàng lỗi (kho 154): lấy trên phiếu thông báo mua hàng mới nhất của lô.
      def39 là mã lý do, tra tên trong danh mục bas_base_code (code_type = '105'); không tra được
      tên thì dùng luôn nội dung def39. Thiếu danh mục thì chỉ mất phần chữ, không hỏng bảng tồn. */
BEGIN TRY
  INSERT INTO #sol (goods_no, made_lot, solution)
  SELECT CAST(s.goods_no AS varchar(50)) COLLATE DATABASE_DEFAULT,
         CAST(s.made_lot AS varchar(100)) COLLATE DATABASE_DEFAULT,
         CAST(s.solution AS nvarchar(400)) COLLATE DATABASE_DEFAULT
  FROM OPENQUERY([rds], '
      SELECT t.goods_no, t.made_lot, COALESCE(bc.base_name, t.def39) AS solution
      FROM (
          SELECT n.goods_no, n.made_lot, n.def39,
                 ROW_NUMBER() OVER (PARTITION BY n.goods_no, n.made_lot
                                    ORDER BY n.sheet_no DESC, n.sheet_id DESC) AS rn
          FROM erp_t8_gi.dbo.pur_notice2 n WITH (NOLOCK)
          WHERE ISNULL(n.def39, '''') <> '''' AND ISNULL(n.made_lot, '''') <> ''''
            AND EXISTS (
                SELECT 1
                FROM erp_t8_gi.dbo.pur_in2 b WITH (NOLOCK)
                JOIN erp_t8_gi.dbo.pur_in1 a WITH (NOLOCK) ON a.sheet_no = b.sheet_no
                WHERE b.st_no = ''154'' AND a.sheet_sta = ''1''
                  AND b.goods_no = n.goods_no AND b.made_lot = n.made_lot)
      ) t
      OUTER APPLY (
          SELECT TOP 1 c.base_name
          FROM erp_t8_gi.dbo.bas_base_code c WITH (NOLOCK)
          WHERE c.code_type = ''105''
            AND c.base_code COLLATE Latin1_General_BIN = t.def39 COLLATE Latin1_General_BIN
      ) bc
      WHERE t.rn = 1') s;
END TRY
BEGIN CATCH
  /* Không truy vấn được danh mục giải pháp: cột "Lý do tồn" của kho 154 để trống. */
END CATCH

/* 1. Tồn kho 101 + 122 + 154, mọi nhóm hàng (M1–M6, J4, RI…).
   Bảng "Chi tiết tồn kho" và thẻ "Tổng giá trị tồn kho" lấy đúng tập này, nên hai số luôn khớp;
   các thẻ/biểu đồ khác vẫn tự lọc M1–M6 theo câu SQL riêng của chúng. */
SELECT st.st_no, st.cust_style, st.made_lot, st.goods_type_desc, st.goods_no, st.goods_name,
       st.end_qty, st.end_usd, st.unit_no, st.made_lot_date,
       CASE
           WHEN st.stock_in_date IS NULL THEN st.made_lot_date
           WHEN st.made_lot_date IS NULL THEN st.stock_in_date
           WHEN st.stock_in_date > st.made_lot_date THEN st.stock_in_date
           ELSE st.made_lot_date
       END AS stock_date,
       CAST(N'' AS nvarchar(400)) AS reason_dl
INTO #stock
FROM bi_stock st WITH (NOLOCK)
WHERE st.st_no IN ('101','122','154') AND st.end_qty > 0;

/* Lý do tồn của kho 154 = giải pháp xử lý trên phiếu thông báo mua hàng (bảng #sol ở trên). */
UPDATE s SET s.reason_dl = LTRIM(RTRIM(ISNULL(sol.solution, N'')))
FROM #stock s
JOIN #sol sol ON sol.goods_no = s.goods_no AND sol.made_lot = s.made_lot
WHERE s.st_no = '154';

/* Kho 101/122: lý do do bộ phận kho ghi ở bi_stock_reason; chưa được cấp quyền đọc thì để trống. */
IF HAS_PERMS_BY_NAME(DB_NAME() + '.dbo.bi_stock_reason', 'OBJECT', 'SELECT') = 1
BEGIN
  EXEC sys.sp_executesql N'
    UPDATE s SET s.reason_dl = LTRIM(RTRIM(ISNULL(r.reason_dl, N'''')))
    FROM #stock s
    JOIN dbo.bi_stock_reason r WITH (NOLOCK)
      ON r.goods_no = s.goods_no AND r.made_lot = s.made_lot
    WHERE s.st_no IN (''101'',''122'')';
END

/* 2. Mã hàng cần tra ngày phiếu nhận (kho 154 dùng ngày tồn trong sổ nên không cần tra),
      chia nhóm 300 mã một lần vì OPENQUERY không nhận chuỗi quá dài. */
SELECT goods_no, (ROW_NUMBER() OVER (ORDER BY goods_no) - 1) / 300 AS grp
INTO #goods
FROM (SELECT DISTINCT goods_no FROM #stock WHERE st_no <> '154') d;

DECLARE @g int = 0, @gmax int;
SELECT @gmax = ISNULL(MAX(grp), -1) FROM #goods;
CREATE TABLE #pin (goods_no nvarchar(50) NOT NULL, made_lot nvarchar(100) NULL, pin_date datetime NOT NULL);

DECLARE @list nvarchar(max), @sql nvarchar(max);
WHILE @g <= @gmax
BEGIN
  SELECT @list = STRING_AGG(CAST('''''' + goods_no + '''''' AS nvarchar(max)), ',')
  FROM #goods WHERE grp = @g;
  SET @sql = N'
  INSERT INTO #pin (goods_no, made_lot, pin_date)
  SELECT goods_no, made_lot, pin_date
  FROM OPENQUERY([rds], ''
      SELECT b.goods_no, b.made_lot, MIN(a.sheet_date) AS pin_date
      FROM erp_t8_gi.dbo.pur_in2 b WITH (NOLOCK)
      JOIN erp_t8_gi.dbo.pur_in1 a WITH (NOLOCK) ON a.sheet_no = b.sheet_no
      WHERE a.sheet_sta = ''''1'''' AND b.sheet_sta = ''''1''''
        AND (b.sheet_qty <> 0 OR b.sheet_qty1 <> 0)
        AND b.goods_no IN (' + @list + N')
      GROUP BY b.goods_no, b.made_lot'')';
  EXEC sys.sp_executesql @sql;
  SET @g += 1;
END
CREATE CLUSTERED INDEX ix_pin ON #pin (goods_no, made_lot);

SELECT s.cust_style          AS style,
       s.made_lot            AS mat_lot,
       s.goods_type_desc     AS mat_type,
       s.goods_no            AS mat_no,
       s.goods_name          AS mat_name,
       s.st_no               AS st_no,
       s.unit_no             AS unit_no,
       /* Ngày nhập kho: kho 154 lấy ngày tồn trong sổ, 101/122 lấy ngày phiếu nhận mua.
          Lô chưa xác định được ngày thì vẫn giữ dòng, cờ no_pin = 1 để giao diện ghi dấu *. */
       x.wh_date             AS po_wh_date,
       CASE WHEN x.wh_date IS NULL THEN 1 ELSE 0 END AS no_pin,
       DATEDIFF(DAY, x.wh_date, GETDATE()) AS stock_days,
       /* Tuổi lô tính từ ngày tạo lô (made_lot_date) — khác ngày nhập kho chính thức. */
       s.made_lot_date       AS lot_date,
       DATEDIFF(DAY, s.made_lot_date, GETDATE()) AS lot_age_days,
       CASE WHEN x.wh_date < DATEADD(DAY, -30, GETDATE()) THEN 1 ELSE 0 END AS is_aged,
       s.reason_dl           AS reason_dl,
       s.end_qty             AS stock_qty,
       s.end_usd             AS stock_usd,
       LEFT(s.goods_no, 2)   AS mat_group,
       YEAR(x.wh_date)       AS wh_year
FROM #stock s
LEFT JOIN #pin p ON p.goods_no = s.goods_no AND p.made_lot = s.made_lot
CROSS APPLY (SELECT CASE WHEN s.st_no = '154' THEN s.stock_date ELSE p.pin_date END AS wh_date) x
/* Giữ cả lô chưa rõ ngày nhập kho, và lô nhập từ ngày 1/1 của (năm nay − 5) trở đi. */
WHERE x.wh_date IS NULL OR x.wh_date >= DATEFROMPARTS(YEAR(GETDATE()) - 5, 1, 1);

DROP TABLE IF EXISTS #stock; DROP TABLE IF EXISTS #goods; DROP TABLE IF EXISTS #pin; DROP TABLE IF EXISTS #sol;
`.trim();

/**
 * Sáu con số thẻ KPI — đúng câu SQL tổng hợp của khách, chạy một lần trên máy chủ BI.
 *
 * 1. occupied_slots     : số ô kệ đang có hàng (wh_placements, qty > 0); tổng số ô kệ
 *                         đếm theo sơ đồ kho F3 + F10 ở phía ứng dụng
 * 2. stock_usd          : tổng giá trị tồn 101 + 122 (mọi nhóm hàng, mốc ngày nhập chính thức, 4 năm)
 * 3. early_usd          : giá trị lô về sớm ≥ 3 ngày trong 6 tháng gần nhất (quy USD,
 *                         đúng bản SQL khách gửi: mọi nhóm hàng, chỉ lấy phiếu đã xác nhận)
 * 4. stock_usd_over_1m  : phần tồn đã nằm kho > 30 ngày (cùng cách tính với stock_usd)
 * 5. fail_lot_count     : số lô IQC FAIL (kho 154 hiện tại + snapshot tháng trước)
 * 6. due_week_lot_count : số lô dự kiến về trong 7 ngày tới, chưa có phiếu nhận
 */
export const KPI_SUMMARY_SQL = `
SET NOCOUNT ON;
DROP TABLE IF EXISTS #stock; DROP TABLE IF EXISTS #goods; DROP TABLE IF EXISTS #pin;

DECLARE @occupied_slots int;

/* Số ô kệ ĐANG CÓ HÀNG. Tổng số ô kệ không ghi ở đây nữa: đếm theo sơ đồ kho thật
   (data/warehouse-f3.json + warehouse-f10.json) ở phía ứng dụng, vì sơ đồ mới là nguồn đúng. */
SELECT @occupied_slots = COUNT(DISTINCT loc)
FROM [rds].[erp_t8_gi].swh.wh_placements WITH (NOLOCK)
WHERE qty > 0;

SELECT st.goods_no, st.made_lot, st.end_usd, st.stock_in_date
INTO #stock
FROM bi_stock st WITH (NOLOCK)
WHERE st.st_no IN ('101','122') AND st.end_qty > 0;

SELECT goods_no, (ROW_NUMBER() OVER (ORDER BY goods_no) - 1) / 300 AS grp
INTO #goods
FROM (SELECT DISTINCT goods_no FROM #stock) d;

DECLARE @g int = 0, @gmax int;
SELECT @gmax = ISNULL(MAX(grp), -1) FROM #goods;

CREATE TABLE #pin (goods_no nvarchar(50) NOT NULL, made_lot nvarchar(100) NULL, pin_date datetime NOT NULL);

DECLARE @list nvarchar(max), @sql nvarchar(max);
WHILE @g <= @gmax
BEGIN
  SELECT @list = STRING_AGG(CAST('''''' + goods_no + '''''' AS nvarchar(max)), ',')
  FROM #goods WHERE grp = @g;
  SET @sql = N'
  INSERT INTO #pin (goods_no, made_lot, pin_date)
  SELECT goods_no, made_lot, pin_date
  FROM OPENQUERY([rds], ''
      SELECT b.goods_no, b.made_lot, MIN(a.sheet_date) AS pin_date
      FROM erp_t8_gi.dbo.pur_in2 b WITH (NOLOCK)
      JOIN erp_t8_gi.dbo.pur_in1 a WITH (NOLOCK) ON a.sheet_no = b.sheet_no
      WHERE a.sheet_sta = ''''1'''' AND b.sheet_sta = ''''1''''
        AND (b.sheet_qty <> 0 OR b.sheet_qty1 <> 0)
        AND b.goods_no IN (' + @list + N')
      GROUP BY b.goods_no, b.made_lot'')';
  EXEC sys.sp_executesql @sql;
  SET @g += 1;
END
CREATE CLUSTERED INDEX ix_pin ON #pin (goods_no, made_lot);

DECLARE @stock_usd decimal(18,2), @stock_usd_over_1m decimal(18,2);
SELECT @stock_usd         = SUM(s.end_usd),
       @stock_usd_over_1m = SUM(CASE WHEN x.wh_date < DATEADD(DAY, -30, GETDATE()) THEN s.end_usd ELSE 0 END)
FROM #stock s
LEFT JOIN #pin p ON p.goods_no = s.goods_no AND p.made_lot = s.made_lot
CROSS APPLY (SELECT COALESCE(p.pin_date, s.stock_in_date) AS wh_date) x
WHERE x.wh_date >= DATEFROMPARTS(YEAR(GETDATE()) - 3, 1, 1);

DECLARE @early_usd decimal(18,2);
SELECT @early_usd = early_usd FROM OPENQUERY([rds], '
  SELECT SUM(n.sheet_qty * n.sheet_pri * c.cur_rate / NULLIF(c2.cur_rate, 0)) AS early_usd
  FROM erp_t8_gi.dbo.pur_notice1 n1 WITH (NOLOCK)
  JOIN erp_t8_gi.dbo.pur_notice2 n  WITH (NOLOCK) ON n.sheet_no = n1.sheet_no
  JOIN erp_t8_gi.dbo.pur_order2  o  WITH (NOLOCK) ON n.pur_no = o.sheet_no AND n.pur_id = o.sheet_id
  JOIN erp_t8_gi.dbo.pur_order1  o1 WITH (NOLOCK) ON o.sheet_no = o1.sheet_no
  JOIN erp_t8_gi.dbo.pur_plan2   p  WITH (NOLOCK) ON p.sheet_no = o.plan_no AND p.sheet_id = o.plan_id
  JOIN erp_t8_gi.dbo.pur_plan1   p1 WITH (NOLOCK) ON p1.sheet_no = p.sheet_no
  LEFT JOIN erp_t8_gi.dbo.bas_cur_acc c  WITH (NOLOCK) ON c.cur_code = o1.cur_no AND c.acc_period = CONVERT(CHAR(6), o1.sheet_date, 112)
  LEFT JOIN erp_t8_gi.dbo.bas_cur_acc c2 WITH (NOLOCK) ON c2.cur_code = ''USD'' AND c2.acc_period = CONVERT(CHAR(6), o1.sheet_date, 112)
  WHERE p.close_sw = 0 AND p1.close_sw = 0
    AND n1.sheet_sta = ''1'' AND n.sheet_sta = ''1''
    AND n1.sheet_date >= DATEADD(MONTH, DATEDIFF(MONTH, 0, GETDATE()) - 5, 0)
    AND n1.sheet_date <  DATEADD(MONTH, DATEDIFF(MONTH, 0, GETDATE()) + 1, 0)
    AND LEFT(o.goods_no, 2) IN (''M1'',''M2'',''M3'',''M4'',''M5'',''M6'')
    AND DATEDIFF(DAY, o.del_date, n1.sheet_date) <= -3');

DECLARE @fail_lot_count int;
/* Đếm lô lỗi đúng theo câu SQL mới của khách: mỗi lô còn hàng trong kho 154 là 1 lô.
   Bỏ nguồn "chốt tháng trước" và mốc 5 năm để thẻ khớp đúng bảng chi tiết + biểu đồ tuổi tồn
   (bảng đó cũng chỉ tính kho 154). */
SELECT @fail_lot_count = COUNT(*)
FROM (SELECT DISTINCT goods_no, made_lot
      FROM bi_stock WITH (NOLOCK)
      WHERE st_no = '154' AND end_qty > 0) t;

DECLARE @due_week_lot_count int;
SELECT @due_week_lot_count = COUNT(*)
FROM [rds].[erp_t8_gi].dbo.pur_order2 o WITH (NOLOCK)
JOIN [rds].[erp_t8_gi].dbo.pur_order1 o1 WITH (NOLOCK) ON o.sheet_no = o1.sheet_no
JOIN [rds].[erp_t8_gi].dbo.pur_plan2  p  WITH (NOLOCK) ON p.sheet_no = o.plan_no AND p.sheet_id = o.plan_id
JOIN [rds].[erp_t8_gi].dbo.pur_plan1  p1 WITH (NOLOCK) ON p1.sheet_no = p.sheet_no
WHERE o.close_sw = 0 AND o1.close_sw = 0 AND o.sheet_sta = 1 AND p.close_sw = 0 AND p1.close_sw = 0
  AND o.goods_no LIKE 'M[1-6]%'
  AND o.del_date >= CAST(GETDATE() AS date)
  AND o.del_date <  DATEADD(DAY, 7, CAST(GETDATE() AS date))
  AND NOT EXISTS (SELECT 1 FROM [rds].[erp_t8_gi].dbo.pur_notice2 n WITH (NOLOCK)
                  WHERE n.pur_no = o.sheet_no AND n.pur_id = o.sheet_id);

SELECT ISNULL(@occupied_slots, 0)     AS occupied_slots,
       ISNULL(@stock_usd, 0)          AS stock_usd,
       ISNULL(@early_usd, 0)          AS early_usd,
       ISNULL(@stock_usd_over_1m, 0)  AS stock_usd_over_1m,
       ISNULL(@fail_lot_count, 0)     AS fail_lot_count,
       ISNULL(@due_week_lot_count, 0) AS due_week_lot_count;

DROP TABLE IF EXISTS #tf;
`.trim();

/**
 * Danh sách lô về sớm ≥ 3 ngày trong 6 tháng gần nhất — cùng điều kiện và cùng công thức
 * tiền với KPI_SUMMARY_SQL, nên cộng cột amount của bảng này ra đúng số trên thẻ "giao sớm".
 *
 * Không join bas_goods để lấy tên hàng: gần 9.400 dòng × tên hàng dài làm câu truy vấn
 * chậm gấp 3–4 lần; tên hàng của 50 dòng đang hiện được tra riêng (goodsNameSql).
 */
export const EARLY_LOTS_SQL = `
select n1.sheet_date as rcv_date,
       o.sheet_no as po_no,
       o.goods_no as mat_no,
       n.def02 as style,
       p.req_date as pmc_date,
       o.del_date as due_date,
       n.sheet_qty as qty,
       isnull(n.unit_no, o.unit_no) as unit_no,
       (n.sheet_qty * n.sheet_pri * c.cur_rate / NULLIF(c2.cur_rate, 0)) as amount,
       datediff(day, o.del_date, n1.sheet_date) as gap_days
from pur_notice1 n1 with (nolock)
join pur_notice2 n with (nolock) on n.sheet_no = n1.sheet_no
join pur_order2 o with (nolock) on n.pur_no = o.sheet_no and n.pur_id = o.sheet_id
join pur_order1 o1 with (nolock) on o.sheet_no = o1.sheet_no
join pur_plan2 p with (nolock) on p.sheet_no = o.plan_no and p.sheet_id = o.plan_id
join pur_plan1 p1 with (nolock) on p1.sheet_no = p.sheet_no
left join bas_cur_acc c with (nolock) on c.cur_code = o1.cur_no
  and c.acc_period = convert(char(6), o1.sheet_date, 112)
left join bas_cur_acc c2 with (nolock) on c2.cur_code = 'USD'
  and c2.acc_period = convert(char(6), o1.sheet_date, 112)
where p.close_sw = 0 and p1.close_sw = 0
  and n1.sheet_sta = '1' and n.sheet_sta = '1'
  and n1.sheet_date >= dateadd(month, datediff(month, 0, getdate()) - 5, 0)
  and n1.sheet_date <  dateadd(month, datediff(month, 0, getdate()) + 1, 0)
  /* Chỉ NPL M1–M6 như câu SQL của khách: vài chục lô mã N… (bao bì/khác) không thuộc
     phạm vi dashboard nên phải loại, nếu không biểu đồ nhóm hàng không cộng đủ bằng tổng. */
  and left(o.goods_no, 2) in ('M1','M2','M3','M4','M5','M6')
  and datediff(day, o.del_date, n1.sheet_date) <= -3
`.trim();

/** Danh sách lô dự kiến về trong 7 ngày tới, chưa có phiếu nhận — cùng điều kiện với KPI_SUMMARY_SQL. */
export const DUE_WEEK_LOTS_SQL = `
select o.sheet_no as po_no,
       o.goods_no as mat_no,
       o.del_date as due_date,
       o.sheet_qty as qty,
       o.unit_no as unit_no
from pur_order2 o with (nolock)
join pur_order1 o1 with (nolock) on o.sheet_no = o1.sheet_no
join pur_plan2 p with (nolock) on p.sheet_no = o.plan_no and p.sheet_id = o.plan_id
join pur_plan1 p1 with (nolock) on p1.sheet_no = p.sheet_no
where o.close_sw = 0 and o1.close_sw = 0 and o.sheet_sta = 1 and p.close_sw = 0 and p1.close_sw = 0
  and o.goods_no like 'M[1-6]%'
  and o.del_date >= cast(getdate() as date)
  and o.del_date < dateadd(day, 7, cast(getdate() as date))
  and not exists (select 1 from pur_notice2 n with (nolock)
                  where n.pur_no = o.sheet_no and n.pur_id = o.sheet_id)
`.trim();

/**
 * Bảng + biểu đồ của thẻ "Số lô hàng lỗi chưa xử lý" — đúng câu SQL khách gửi (chạy trên BI):
 *
 *  #sol  : giải pháp xử lý của từng lô, lấy ở phiếu nhận pur_notice2.def39, đổi mã sang
 *          tên đọc được qua bas_base_code (chỉ lấy phiếu mới nhất của mỗi lô).
 *  #lots : mỗi lô còn hàng trong kho 154, ngày tồn = mốc muộn hơn giữa ngày nhập kho
 *          và ngày của số lô (thiếu bên nào thì lấy bên còn lại).
 *
 * Trả về 4 bảng liên tiếp:
 *  1. kế hoạch xử lý (đếm lô theo từng giải pháp)
 *  2. cảnh báo tuổi tồn (trên 3 tháng / 1-3 tháng / trên 15 ngày / dưới 15 ngày / tổng)
 *  3. danh sách chi tiết từng lô
 *  4. tổng số lô (một dòng) — để thẻ KPI và bảng chi tiết luôn bằng nhau
 */
export const FAIL_PANEL_SQL = `
SET NOCOUNT ON;
DROP TABLE IF EXISTS #sol, #lots;

SELECT CAST(goods_no AS varchar(50)) AS goods_no, CAST(made_lot AS varchar(100)) AS made_lot, solution
INTO #sol
FROM OPENQUERY([rds], '
    SELECT t.goods_no, t.made_lot, COALESCE(bc.base_name, t.def39) AS solution
    FROM ( SELECT n.goods_no, n.made_lot, n.def39,
                  ROW_NUMBER() OVER (PARTITION BY n.goods_no, n.made_lot ORDER BY n.sheet_no DESC, n.sheet_id DESC) AS rn
           FROM erp_t8_gi.dbo.pur_notice2 n WITH (NOLOCK)
           WHERE ISNULL(n.def39, '''') <> '''' AND ISNULL(n.made_lot, '''') <> ''''
             AND EXISTS (SELECT 1 FROM erp_t8_gi.dbo.pur_in2 b WITH (NOLOCK)
                         JOIN erp_t8_gi.dbo.pur_in1 a WITH (NOLOCK) ON a.sheet_no = b.sheet_no
                         WHERE b.st_no = ''154'' AND a.sheet_sta = ''1''
                           AND b.goods_no = n.goods_no AND b.made_lot = n.made_lot)
    ) t
    OUTER APPLY (SELECT TOP 1 c.base_name FROM erp_t8_gi.dbo.bas_base_code c WITH (NOLOCK)
                 WHERE c.base_code COLLATE Latin1_General_BIN = t.def39 COLLATE Latin1_General_BIN) bc
    WHERE t.rn = 1');

SELECT st.goods_no, st.made_lot, MIN(d.stock_date) AS stock_date, MAX(s.solution) AS solution
INTO #lots
FROM bi_stock st WITH (NOLOCK)
CROSS APPLY (SELECT CASE
                    WHEN st.stock_in_date IS NULL THEN st.made_lot_date
                    WHEN st.made_lot_date IS NULL THEN st.stock_in_date
                    WHEN st.stock_in_date > st.made_lot_date THEN st.stock_in_date
                    ELSE st.made_lot_date
                END AS stock_date) d
LEFT JOIN #sol s ON s.goods_no = st.goods_no AND s.made_lot = st.made_lot
WHERE st.st_no = '154' AND st.end_qty > 0
GROUP BY st.goods_no, st.made_lot;

/* 1. Kế hoạch xử lý những lô hàng Fail */
SELECT k.sort_no, k.solution, COUNT(l.made_lot) AS so_lo
FROM (VALUES (1, N'AOD / 选用', N'%AOD%'),
             (2, N'Suppliers paid rework cost on site / 供应商支付返工费', N'%rework%'),
             (3, N'Replaced Material by Vendor / 供应商补料 (Using orginal PO 用回原PO号)', N'%Replaced%'),
             (4, N'Return to Vendor / 退回供应商 (Y/N)', N'%Return to Vendor%'),
             (5, N'Scrap / 报废', N'%Scrap%'),
             (6, N'Not yet determined / 尚未确定', NULL)) k(sort_no, solution, keyword)
LEFT JOIN #lots l ON (k.keyword IS NOT NULL AND l.solution LIKE k.keyword)
                  OR (k.keyword IS NULL AND (l.solution IS NULL OR l.solution LIKE N'%Not yet%'))
GROUP BY k.sort_no, k.solution
ORDER BY k.sort_no;

/* 2. Cảnh báo tuổi tồn kho hàng Fail */
SELECT b.sort_no, b.nhom, ISNULL(x.so_lo, 0) AS so_lo
FROM (VALUES (1, N'Trên 3 Tháng'), (2, N'1-3 Tháng'), (3, N'Trên 15 Ngày'), (4, N'Dưới 15 Ngày')) b(sort_no, nhom)
LEFT JOIN (SELECT CASE WHEN age > 90 THEN 1 WHEN age > 30 THEN 2 WHEN age > 15 THEN 3 ELSE 4 END AS sort_no, COUNT(*) AS so_lo
           FROM (SELECT DATEDIFF(DAY, stock_date, GETDATE()) AS age FROM #lots WHERE stock_date IS NOT NULL) a
           GROUP BY CASE WHEN age > 90 THEN 1 WHEN age > 30 THEN 2 WHEN age > 15 THEN 3 ELSE 4 END) x ON x.sort_no = b.sort_no
UNION ALL
SELECT 5, N'Total', COUNT(*) FROM #lots WHERE stock_date IS NOT NULL
ORDER BY sort_no;

/* 3. Danh sách chi tiết từng lô */
SELECT st.goods_name AS goods_name, st.goods_no AS goods_no, st.made_lot AS made_lot,
       d.stock_date AS stock_date, DATEDIFF(DAY, d.stock_date, GETDATE()) AS age,
       st.end_qty AS qty, st.unit_no AS unit_no, st.end_usd AS end_usd,
       s.solution AS solution, st.cust_style AS cust_style, st.cust_name AS cust_name,
       st.effect_no AS effect_no
FROM bi_stock st WITH (NOLOCK)
CROSS APPLY (SELECT CASE
                    WHEN st.stock_in_date IS NULL THEN st.made_lot_date
                    WHEN st.made_lot_date IS NULL THEN st.stock_in_date
                    WHEN st.stock_in_date > st.made_lot_date THEN st.stock_in_date
                    ELSE st.made_lot_date
                END AS stock_date) d
LEFT JOIN #sol s ON s.goods_no = st.goods_no AND s.made_lot = st.made_lot
WHERE st.st_no = '154'
ORDER BY age DESC, st.goods_no, st.made_lot;

/* 4. Tổng số lô — con số trên thẻ và trên đầu bảng chi tiết */
SELECT COUNT(*) AS lots,
       SUM(CASE WHEN solution IS NULL THEN 1 ELSE 0 END) AS no_solution
FROM #lots;

DROP TABLE IF EXISTS #sol, #lots;
`.trim();

/** Tên hàng cho danh sách lô fail (bi_stock ở kho 154 không có tên hàng). */
export const goodsNameSql = (matNos) => `
select g.goods_no as mat_no, g.goods_name as mat_name
from bas_goods g with (nolock)
where g.goods_no in (${matNos.map((code) => `'${String(code).replace(/'/g, "''")}'`).join(', ') || "''"})
`.trim();


/**
 * Cau SQL tim nhom ma nguyen phu lieu trong bas_goods_type.
 *
 * Tra ve 2 cot: code (goods_type) va name (goods_type_desc).
 * Tim theo ca ma va ten; ma bat dau bang tu khoa duoc uu tien len truoc.
 */
export const GOODS_TYPE_SQL = `
SELECT TOP (@limit)
    t.goods_type      AS code,
    t.goods_type_desc AS name
FROM bas_goods_type t WITH (NOLOCK)
WHERE (@q = N''
   OR t.goods_type LIKE N'%' + @q + N'%'
   OR t.goods_type_desc LIKE N'%' + @q + N'%')
ORDER BY
    CASE WHEN t.goods_type LIKE @q + N'%' THEN 0 ELSE 1 END,
    LEN(t.goods_type),
    t.goods_type
`.trim();
