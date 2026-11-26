BEGIN;
CREATE OR REPLACE FUNCTION public.yarn_report(report_name text) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
IF NOT app_private.is_administrator() THEN RAISE EXCEPTION 'Yetki gerekli'; END IF;
IF report_name='stock_report' THEN RETURN (SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT m.created_at, i.sku, i.name, sl.lot_code, w.name AS warehouse,
                      m.movement_type, m.quantity_delta, i.uom, m.reference_id, m.actor, m.note
               FROM public.stock_movements m JOIN public.stock_lots sl ON sl.id = m.stock_lot_id
               JOIN public.items i ON i.id = sl.item_id JOIN public.warehouses w ON w.id = sl.warehouse_id
               ORDER BY m.id DESC) x); END IF;
IF report_name='quality_report' THEN RETURN (SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT r.created_at, s.code, s.stage, wo.number, t.team_number, b.barcode,
                      s.cart_code, s.standard_bobbin_barcode, s.standard_sequence_number,
                      r.sequence_number, r.result, d.code AS defect_code, d.name AS defect_name,
                      r.resulting_grade, s.created_by, r.note
               FROM public.quality_results r JOIN public.quality_sessions s ON s.id = r.session_id
               JOIN public.bobbins b ON b.id = r.bobbin_id JOIN public.teams t ON t.id = b.team_id
               JOIN public.work_orders wo ON wo.id = b.work_order_id
               LEFT JOIN public.defect_codes d ON d.id = r.defect_code_id
               ORDER BY s.id DESC, COALESCE(r.sequence_number, r.id)) x); END IF;
IF report_name='team_progress' THEN RETURN (SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (SELECT wo.number, wo.machine_code, t.team_number, COUNT(b.id) AS total,
                      SUM(CASE WHEN b.status = 'produced' THEN 1 ELSE 0 END) AS produced,
                      SUM(CASE WHEN b.status = 'sock_test' THEN 1 ELSE 0 END) AS sock,
                      SUM(CASE WHEN b.status = 'awaiting_tefrik' THEN 1 ELSE 0 END) AS sorting,
                      SUM(CASE WHEN b.status = 'ready_to_pack' THEN 1 ELSE 0 END) AS ready,
                      SUM(CASE WHEN b.status = 'packed' AND c.status = 'open' THEN 1 ELSE 0 END) AS open_carton,
                      SUM(CASE WHEN b.status = 'packed' AND c.status IN ('closed', 'reserved') THEN 1 ELSE 0 END) AS packed,
                      SUM(CASE WHEN b.status = 'shipped' THEN 1 ELSE 0 END) AS shipped
               FROM public.teams t JOIN public.work_orders wo ON wo.id = t.work_order_id
               LEFT JOIN public.bobbins b ON b.team_id = t.id LEFT JOIN public.cartons c ON c.id = b.carton_id
               GROUP BY t.id, wo.id ORDER BY wo.id DESC, t.team_number) x); END IF;
RAISE EXCEPTION 'Rapor bulunamadı'; END $$;
REVOKE ALL ON FUNCTION public.yarn_report(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.yarn_report(text) TO authenticated;
COMMIT;
