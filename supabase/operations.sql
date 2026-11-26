BEGIN;
DO $$
DECLARE t record;
BEGIN
 FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'app_users' LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON public.%I TO authenticated',t.tablename);
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t.tablename AND policyname='operations_admin') THEN
   EXECUTE format('CREATE POLICY operations_admin ON public.%I FOR ALL TO authenticated USING ((SELECT app_private.is_administrator())) WITH CHECK ((SELECT app_private.is_administrator()))',t.tablename);
  END IF;
 END LOOP;
END $$;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

INSERT INTO public.warehouses(code,name,warehouse_type) VALUES
 ('HAM','Hammadde Deposu','raw'),('ISL','İşletme Deposu','production'),('MAM','Mamul Deposu','finished')
ON CONFLICT(code) DO NOTHING;
INSERT INTO public.items(sku,name,category,uom,created_at) VALUES
 ('AMB-BOBIN','Karton Masura','packaging','adet',now()::text),
 ('AMB-POS','Bobin Poşeti','packaging','adet',now()::text),
 ('AMB-KUTU','Koli Kutusu','packaging','adet',now()::text),
 ('AMB-ETIKET','Koli Etiketi','packaging','adet',now()::text)
ON CONFLICT(sku) DO NOTHING;

CREATE OR REPLACE FUNCTION app_private.stock_change(
 p_item integer,p_lot text,p_warehouse integer,p_grade text,p_delta numeric,
 p_type text,p_reference text,p_actor text,p_note text DEFAULT NULL,p_supplier text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE lot_id integer; balance numeric;
BEGIN
 IF p_delta IS NULL OR p_delta=0 THEN RAISE EXCEPTION 'Geçerli stok miktarı girin'; END IF;
 INSERT INTO public.stock_lots(item_id,lot_code,supplier_lot_code,warehouse_id,quality_grade,quantity,created_at)
 VALUES(p_item,p_lot,p_supplier,p_warehouse,p_grade,0,now()::text)
 ON CONFLICT(item_id,lot_code,quality_grade,warehouse_id) DO NOTHING;
 SELECT id,quantity INTO lot_id,balance FROM public.stock_lots
 WHERE item_id=p_item AND lot_code=p_lot AND warehouse_id=p_warehouse AND quality_grade=p_grade FOR UPDATE;
 IF balance+p_delta<0 THEN RAISE EXCEPTION 'Yetersiz stok. Stok kartı ID %, lot %, mevcut %',p_item,p_lot,balance; END IF;
 UPDATE public.stock_lots SET quantity=quantity+p_delta WHERE id=lot_id;
 INSERT INTO public.stock_movements(stock_lot_id,quantity_delta,movement_type,reference_type,reference_id,actor,note,created_at)
 VALUES(lot_id,p_delta,p_type,'operation',p_reference,p_actor,p_note,now()::text);
END $$;
REVOKE ALL ON FUNCTION app_private.stock_change(integer,text,integer,text,numeric,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.stock_change(integer,text,integer,text,numeric,text,text,text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.yarn_bootstrap() RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
SELECT jsonb_build_object(
 'items',(SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.sku),'[]') FROM public.items i),
 'warehouses',(SELECT coalesce(jsonb_agg(to_jsonb(w)),'[]') FROM public.warehouses w),
 'stockLots',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (
   SELECT sl.*,i.sku,i.name item_name,i.category,w.code warehouse_code,w.name warehouse_name
   FROM public.stock_lots sl JOIN public.items i ON i.id=sl.item_id JOIN public.warehouses w ON w.id=sl.warehouse_id WHERE sl.quantity>0
 ) x),
 'recipes',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (
   SELECT r.*,i.sku,i.name,(SELECT coalesce(jsonb_agg(jsonb_build_object('sku',ri.sku,'name',ri.name,'grams_per_kg',rl.grams_per_kg)),'[]') FROM public.recipe_lines rl JOIN public.items ri ON ri.id=rl.raw_item_id WHERE rl.recipe_id=r.id) lines
   FROM public.recipes r JOIN public.items i ON i.id=r.finished_item_id ORDER BY r.id DESC
 ) x),
 'workOrders',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (
   SELECT wo.*,i.sku,i.name product_name,(SELECT count(*) FROM public.teams t WHERE t.work_order_id=wo.id) team_count,
   (SELECT count(*) FROM public.bobbins b WHERE b.work_order_id=wo.id) bobbin_count
   FROM public.work_orders wo JOIN public.items i ON i.id=wo.product_item_id ORDER BY wo.id DESC
 ) x),
 'cartons',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (
   SELECT c.*,i.sku,i.name product_name,w.code warehouse_code,(SELECT count(*) FROM public.carton_bobbins cb WHERE cb.carton_id=c.id AND cb.removed_at IS NULL) bobbin_count
   FROM public.cartons c JOIN public.items i ON i.id=c.product_item_id JOIN public.warehouses w ON w.id=c.warehouse_id ORDER BY c.id DESC
 ) x),
 'orders',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (
   SELECT o.*,(SELECT coalesce(jsonb_agg(to_jsonb(l)||jsonb_build_object('sku',i.sku,'product_name',i.name)),'[]') FROM public.sales_order_lines l JOIN public.items i ON i.id=l.product_item_id WHERE l.sales_order_id=o.id) lines
   FROM public.sales_orders o ORDER BY o.id DESC
 ) x),
 'defectCodes',(SELECT coalesce(jsonb_agg(to_jsonb(d)),'[]') FROM public.defect_codes d),
 'summary',jsonb_build_object(
   'work_orders',(SELECT count(*) FROM public.work_orders WHERE status<>'closed'),
   'open_cartons',(SELECT count(*) FROM public.cartons WHERE status IN ('open','closed','reserved')),
   'ready_bobbins',(SELECT count(*) FROM public.bobbins WHERE status='ready_to_pack'),
   'finished_kg',(SELECT coalesce(sum(sl.quantity),0) FROM public.stock_lots sl JOIN public.warehouses w ON w.id=sl.warehouse_id WHERE w.warehouse_type='finished')
 )
)
$$;
REVOKE ALL ON FUNCTION public.yarn_bootstrap() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.yarn_bootstrap() TO authenticated;

CREATE OR REPLACE FUNCTION public.yarn_api(route text,verb text DEFAULT 'GET',payload jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
#variable_conflict use_column
DECLARE
 parts text[]:=string_to_array(trim(both '/' from route),'/');
 actor_name text; item public.items%rowtype; wo public.work_orders%rowtype;
 material public.work_order_materials%rowtype; lot public.stock_lots%rowtype;
 carton public.cartons%rowtype; bobbin public.bobbins%rowtype; session public.quality_sessions%rowtype;
 defect public.defect_codes%rowtype; line_item public.sales_order_lines%rowtype;
 rec record; entry jsonb; allocation jsonb; result jsonb;
 new_id integer; parent_id integer; count_b integer; changed integer:=0; qty numeric; grams numeric;
 net numeric; tare numeric; gross numeric; code text; lot_code text; grade text; target text;
 wh_raw integer; wh_prod integer; wh_finished integer; order_id integer; accounted integer;
BEGIN
 IF NOT app_private.is_administrator() THEN RAISE EXCEPTION 'Aktif administrator yetkisi gerekir'; END IF;
 SELECT display_name INTO actor_name FROM public.app_users WHERE user_id=auth.uid();
 IF verb<>'GET' THEN PERFORM pg_advisory_xact_lock(710944); END IF;
 SELECT id INTO wh_raw FROM public.warehouses WHERE code='HAM';
 SELECT id INTO wh_prod FROM public.warehouses WHERE code='ISL';
 SELECT id INTO wh_finished FROM public.warehouses WHERE code='MAM';
 IF route='/api/bootstrap' AND verb='GET' THEN RETURN public.yarn_bootstrap(); END IF;

 IF parts[2]='work-orders' AND verb='GET' THEN
  SELECT * INTO STRICT wo FROM public.work_orders WHERE id=parts[3]::integer;
  RETURN to_jsonb(wo)||jsonb_build_object(
   'materials',(SELECT coalesce(jsonb_agg(to_jsonb(m)||jsonb_build_object('sku',i.sku,'name',i.name,'lot_code',s.lot_code,'raw_remaining',s.quantity)),'[]') FROM public.work_order_materials m JOIN public.items i ON i.id=m.raw_item_id JOIN public.stock_lots s ON s.id=m.source_stock_lot_id WHERE m.work_order_id=wo.id),
   'teams',(SELECT coalesce(jsonb_agg(to_jsonb(t)||jsonb_build_object('bobbin_count',(SELECT count(*) FROM public.bobbins b WHERE b.team_id=t.id)) ORDER BY t.team_number),'[]') FROM public.teams t WHERE t.work_order_id=wo.id));
 END IF;

 IF parts[2]='purchase-receipts' AND verb='POST' THEN
  SELECT * INTO STRICT item FROM public.items WHERE sku=upper(trim(payload->>'itemSku')) AND category IN ('raw_material','packaging') AND active=1;
  qty:=(payload->>'quantity')::numeric; lot_code:=upper(trim(payload->>'lotCode'));
  IF qty IS NULL OR qty<=0 OR coalesce(lot_code,'')='' THEN RAISE EXCEPTION 'Lot ve sıfırdan büyük miktar girin'; END IF;
  PERFORM app_private.stock_change(item.id,lot_code,wh_raw,'n/a',qty,'purchase_receipt',coalesce(nullif(payload->>'receiptNo',''),'GR-'||gen_random_uuid()::text),actor_name,NULL,coalesce(nullif(payload->>'supplierLotCode',''),lot_code));
 ELSIF parts[2]='items' THEN
  IF verb='PATCH' THEN
   UPDATE public.items SET name=trim(payload->>'name') WHERE id=parts[3]::integer AND sku=payload->>'sku';
   IF NOT FOUND THEN RAISE EXCEPTION 'Stok kartı bulunamadı veya kod değiştirildi'; END IF;
  ELSIF verb='POST' THEN
   IF coalesce(trim(payload->>'name'),'')='' OR coalesce(trim(payload->>'sku'),'')='' THEN RAISE EXCEPTION 'Kod ve ad zorunludur'; END IF;
   INSERT INTO public.items(sku,name,category,uom,created_at) VALUES(upper(trim(payload->>'sku')),trim(payload->>'name'),payload->>'category',payload->>'uom',now()::text);
  ELSE RAISE EXCEPTION 'Desteklenmeyen işlem'; END IF;
 ELSIF parts[2]='recipes' AND verb='POST' THEN
  SELECT * INTO STRICT item FROM public.items WHERE sku=payload->>'finishedSku';
  SELECT jsonb_agg(jsonb_build_object('item_id',i.id,'grams',(l.value->>'gramsPerKg')::numeric)) INTO result
  FROM jsonb_array_elements(payload->'lines') l JOIN public.items i ON i.sku=l.value->>'rawSku';
  IF jsonb_array_length(result)<>jsonb_array_length(payload->'lines') THEN RAISE EXCEPTION 'Hammadde bulunamadı'; END IF;
  PERFORM public.save_recipe(item.id,payload->>'revision',result);
 ELSIF parts[2]='defect-codes' AND verb='POST' THEN
  INSERT INTO public.defect_codes(code,name,stage,default_grade) VALUES(upper(trim(payload->>'code')),trim(payload->>'name'),payload->>'stage','second');
 ELSIF route='/api/work-orders' AND verb='POST' THEN
  SELECT * INTO STRICT item FROM public.items WHERE sku=payload->>'productSku' AND category='finished_good' AND active=1;
  qty:=(payload->>'plannedQtyKg')::numeric;
  IF qty IS NULL OR qty<=0 OR coalesce(trim(payload->>'machineCode'),'')='' THEN RAISE EXCEPTION 'Miktar ve makine girin'; END IF;
  SELECT r.id,r.revision INTO STRICT rec FROM public.recipes r WHERE r.finished_item_id=item.id AND r.active=1 ORDER BY r.id DESC LIMIT 1;
  IF (SELECT count(*) FROM public.recipe_lines WHERE recipe_id=rec.id)<>jsonb_array_length(payload->'materialAllocations') THEN RAISE EXCEPTION 'Her hammadde için lot seçin'; END IF;
  SELECT nextval(pg_get_serial_sequence('public.work_orders','id'))::integer INTO new_id;
  code:='IE-'||to_char(now() AT TIME ZONE 'Europe/Istanbul','YYYYMMDD')||'-'||lpad(new_id::text,5,'0');
  lot_code:=replace(code,'IE-','ML-');
  INSERT INTO public.work_orders(id,number,product_item_id,machine_code,planned_quantity_kg,finished_lot_code,recipe_revision,recipe_snapshot,status,created_by,created_at)
  VALUES(new_id,code,item.id,upper(trim(payload->>'machineCode')),qty,lot_code,rec.revision,
   (SELECT jsonb_agg(to_jsonb(rl))::text FROM public.recipe_lines rl WHERE rl.recipe_id=rec.id),'released',actor_name,now()::text);
  FOR entry IN SELECT to_jsonb(rl)||jsonb_build_object('sku',i.sku) FROM public.recipe_lines rl JOIN public.items i ON i.id=rl.raw_item_id WHERE rl.recipe_id=rec.id LOOP
   SELECT value INTO STRICT allocation FROM jsonb_array_elements(payload->'materialAllocations') WHERE value->>'rawSku'=entry->>'sku';
   SELECT * INTO STRICT lot FROM public.stock_lots WHERE id=(allocation->>'stockLotId')::integer AND item_id=(entry->>'raw_item_id')::integer AND warehouse_id=wh_raw;
   grams:=round(qty*(entry->>'grams_per_kg')::numeric/1000,3);
   IF (allocation->>'requestedQty')::numeric<grams THEN RAISE EXCEPTION 'Talep teorik miktardan az olamaz'; END IF;
   INSERT INTO public.work_order_materials(work_order_id,raw_item_id,source_stock_lot_id,theoretical_qty,requested_qty) VALUES(new_id,lot.item_id,lot.id,grams,coalesce((allocation->>'requestedQty')::numeric,grams));
  END LOOP;
  RETURN jsonb_build_object('workOrderId',new_id,'number',code,'finishedLot',lot_code,'message','İş emri açıldı');
 ELSIF parts[2]='work-orders' AND parts[4]='transfers' AND verb='POST' THEN
  SELECT * INTO STRICT wo FROM public.work_orders WHERE id=parts[3]::integer AND status NOT IN ('closed','completed');
  SELECT * INTO STRICT material FROM public.work_order_materials WHERE id=(payload->>'materialId')::integer AND work_order_id=wo.id FOR UPDATE;
  SELECT * INTO STRICT lot FROM public.stock_lots WHERE id=material.source_stock_lot_id;
  qty:=(payload->>'quantity')::numeric;
  IF qty IS NULL OR qty<=0 THEN RAISE EXCEPTION 'Pozitif miktar girin'; END IF;
  IF payload->>'direction'='to_production' THEN
   PERFORM app_private.stock_change(lot.item_id,lot.lot_code,wh_raw,'n/a',-qty,'warehouse_transfer_out',wo.number,actor_name);
   PERFORM app_private.stock_change(lot.item_id,lot.lot_code,wh_prod,'n/a',qty,'warehouse_transfer_in',wo.number,actor_name,NULL,lot.supplier_lot_code);
   UPDATE public.work_order_materials SET transferred_qty=transferred_qty+qty WHERE id=material.id;
  ELSIF payload->>'direction'='return' THEN
   IF qty>material.transferred_qty-material.returned_qty-material.consumed_qty THEN RAISE EXCEPTION 'İade iş emrinin kalan miktarını aşamaz'; END IF;
   PERFORM app_private.stock_change(lot.item_id,lot.lot_code,wh_prod,'n/a',-qty,'warehouse_return_out',wo.number,actor_name);
   PERFORM app_private.stock_change(lot.item_id,lot.lot_code,wh_raw,'n/a',qty,'warehouse_return_in',wo.number,actor_name);
   UPDATE public.work_order_materials SET returned_qty=returned_qty+qty WHERE id=material.id;
  ELSE RAISE EXCEPTION 'Transfer yönü geçersiz'; END IF;
 ELSIF parts[2]='work-orders' AND parts[4]='teams' AND verb='POST' THEN
  SELECT * INTO STRICT wo FROM public.work_orders WHERE id=parts[3]::integer AND status NOT IN ('closed','completed');
  count_b:=(payload->>'teamNumber')::integer;
  IF count_b IS NULL OR count_b<=0 THEN RAISE EXCEPTION 'Takım numarası girin'; END IF;
  INSERT INTO public.teams(work_order_id,team_number,created_at) VALUES(wo.id,count_b,now()::text) RETURNING id INTO new_id;
  INSERT INTO public.bobbins(barcode,work_order_id,team_id,position_number,product_item_id,finished_lot_code,created_at)
  SELECT 'B-'||wo.number||'-'||lpad(count_b::text,3,'0')||'-'||lpad(p::text,3,'0'),wo.id,new_id,p,wo.product_item_id,wo.finished_lot_code,now()::text FROM generate_series(1,144) p;
  UPDATE public.work_orders SET status='in_production' WHERE id=wo.id;
  RETURN jsonb_build_object('teamId',new_id,'labelsUrl','/labels/team/'||new_id);
 ELSIF route='/api/quality/transfers' AND verb='POST' THEN
  target:=coalesce(payload->>'destination','awaiting_tefrik');
  IF target NOT IN ('sock_test','awaiting_tefrik') THEN RAISE EXCEPTION 'Geçersiz aşama'; END IF;
  FOR bobbin IN SELECT * FROM public.bobbins b WHERE
   (payload ? 'teamId' AND b.team_id=(payload->>'teamId')::integer) OR
   (NOT payload ? 'teamId' AND b.barcode IN (SELECT upper(trim(value)) FROM jsonb_array_elements_text(payload->'barcodes'))) FOR UPDATE LOOP
   IF bobbin.status='produced' AND bobbin.carton_id IS NULL THEN
    UPDATE public.bobbins SET status=target WHERE id=bobbin.id; changed:=changed+1;
   END IF;
  END LOOP;
  RETURN jsonb_build_object('message',changed||' bobin kalite aşamasına gönderildi');
 ELSIF route='/api/quality/sessions' AND verb='POST' THEN
  IF payload->>'stage'='sock' AND (coalesce(trim(payload->>'cartCode'),'')='' OR coalesce(trim(payload->>'standardBobbinBarcode'),'')='' OR coalesce((payload->>'standardSequenceNumber')::integer,0)<1) THEN RAISE EXCEPTION 'Araba, standart bobin ve sıra numarası girin'; END IF;
  new_id:=nextval(pg_get_serial_sequence('public.quality_sessions','id'))::integer;code:='QS-'||new_id;
  INSERT INTO public.quality_sessions(id,code,stage,cart_code,standard_bobbin_barcode,standard_sequence_number,created_by,created_at)
  VALUES(new_id,code,payload->>'stage',payload->>'cartCode',payload->>'standardBobbinBarcode',(payload->>'standardSequenceNumber')::integer,actor_name,now()::text);
  RETURN jsonb_build_object('sessionId',new_id,'code',code);
 ELSIF parts[2]='quality' AND parts[3]='sessions' AND parts[5] IN ('results','team-results') AND verb='POST' THEN
  SELECT * INTO STRICT session FROM public.quality_sessions WHERE id=parts[4]::integer AND status='open' FOR UPDATE;
  IF parts[5]='team-results' THEN
   SELECT jsonb_agg(jsonb_build_object('barcode',b.barcode,'result',payload->>'result','defectCode',payload->>'defectCode','sequenceNumber',b.position_number)) INTO result
   FROM public.bobbins b JOIN public.teams t ON t.id=b.team_id WHERE t.work_order_id=(payload->>'workOrderId')::integer AND t.team_number=(payload->>'teamNumber')::integer;
  ELSE result:=payload->'results'; END IF;
  IF result IS NULL OR jsonb_array_length(result)=0 THEN RAISE EXCEPTION 'Bobin sonucu girin'; END IF;
  FOR entry IN SELECT value FROM jsonb_array_elements(result) LOOP
   SELECT * INTO STRICT bobbin FROM public.bobbins WHERE barcode=upper(trim(entry->>'barcode')) AND carton_id IS NULL AND status<>'shipped' FOR UPDATE;
   grade:=bobbin.quality_grade;parent_id:=NULL;
   IF entry->>'result'='defect' THEN
    SELECT * INTO STRICT defect FROM public.defect_codes WHERE code=entry->>'defectCode' AND active=1 AND stage IN (session.stage,'both');
    parent_id:=defect.id;grade:=defect.default_grade;
   ELSIF entry->>'result'<>'pass' THEN RAISE EXCEPTION 'Geçersiz kalite sonucu'; END IF;
   IF session.stage='sock' AND coalesce((entry->>'sequenceNumber')::integer,0)<1 THEN RAISE EXCEPTION 'Bobin sıra numarası girin'; END IF;
   INSERT INTO public.quality_results(session_id,bobbin_id,sequence_number,result,defect_code_id,note,previous_grade,resulting_grade,created_at)
   VALUES(session.id,bobbin.id,(entry->>'sequenceNumber')::integer,entry->>'result',parent_id,entry->>'note',bobbin.quality_grade,grade,now()::text);
   UPDATE public.bobbins SET quality_grade=grade,status=CASE WHEN session.stage='sock' THEN 'awaiting_tefrik' ELSE 'ready_to_pack' END WHERE id=bobbin.id;
  END LOOP;
  UPDATE public.quality_sessions SET status='completed' WHERE id=session.id;
 ELSIF route='/api/cartons' AND verb='POST' THEN
  SELECT * INTO STRICT wo FROM public.work_orders w WHERE w.finished_lot_code=payload->>'finishedLot' AND w.product_item_id=(SELECT id FROM public.items WHERE sku=payload->>'productSku');
  new_id:=nextval(pg_get_serial_sequence('public.cartons','id'))::integer;
  code:='C-'||to_char(now() AT TIME ZONE 'Europe/Istanbul','YYYYMMDD')||'-'||lpad(new_id::text,5,'0');
  INSERT INTO public.cartons(id,barcode,product_item_id,finished_lot_code,quality_grade,warehouse_id,source_carton_id,created_by,created_at)
  VALUES(new_id,code,wo.product_item_id,wo.finished_lot_code,payload->>'qualityGrade',wh_finished,(SELECT id FROM public.cartons WHERE barcode=payload->>'sourceCartonBarcode' AND status='cancelled'),actor_name,now()::text);
  RETURN jsonb_build_object('cartonId',new_id,'barcode',code);
 ELSIF parts[2]='cartons' AND parts[4]='bobbins' AND verb='POST' THEN
  SELECT * INTO STRICT carton FROM public.cartons WHERE barcode=parts[3] AND status='open' FOR UPDATE;
  IF jsonb_array_length(payload->'barcodes')=0 THEN RAISE EXCEPTION 'Bobin okutun'; END IF;
  FOR code IN SELECT upper(trim(value)) FROM jsonb_array_elements_text(payload->'barcodes') LOOP
   SELECT * INTO STRICT bobbin FROM public.bobbins WHERE barcode=code FOR UPDATE;
   IF bobbin.carton_id IS NOT NULL OR bobbin.status<>'ready_to_pack' THEN RAISE EXCEPTION '% tefrikten geçmemiş veya kolilenmiş',code; END IF;
   IF (bobbin.product_item_id,bobbin.finished_lot_code,bobbin.quality_grade)<>(carton.product_item_id,carton.finished_lot_code,carton.quality_grade) THEN RAISE EXCEPTION 'Stok, lot veya kalite koliyle uyuşmuyor'; END IF;
   INSERT INTO public.carton_bobbins(carton_id,bobbin_id) VALUES(carton.id,bobbin.id);
   UPDATE public.bobbins SET carton_id=carton.id,status='packed' WHERE id=bobbin.id;
  END LOOP;
 ELSIF parts[2]='cartons' AND parts[4]='close' AND verb='POST' THEN
  SELECT * INTO STRICT carton FROM public.cartons WHERE barcode=parts[3] AND status='open' FOR UPDATE;
  net:=(payload->>'netWeightKg')::numeric;tare:=(payload->>'tareWeightKg')::numeric;gross:=(payload->>'grossWeightKg')::numeric;
  IF net IS NULL OR tare IS NULL OR gross IS NULL OR net<=0 OR tare<0 OR abs(net+tare-gross)>0.002 THEN RAISE EXCEPTION 'Brüt ağırlık net ve dara toplamına eşit olmalıdır'; END IF;
  SELECT count(*),min(b.output_accounted) INTO count_b,accounted FROM public.bobbins b WHERE b.carton_id=carton.id;
  IF count_b=0 THEN RAISE EXCEPTION 'Boş koli kapatılamaz'; END IF;
  IF (SELECT count(DISTINCT output_accounted) FROM public.bobbins WHERE carton_id=carton.id)>1 THEN RAISE EXCEPTION 'İlk tartım ve yeniden paketleme bobinleri karıştırılamaz'; END IF;
  IF accounted=0 THEN
   SELECT w.* INTO STRICT wo FROM public.work_orders w WHERE finished_lot_code=carton.finished_lot_code;
   FOR rec IN SELECT m.*,s.lot_code FROM public.work_order_materials m JOIN public.stock_lots s ON s.id=m.source_stock_lot_id WHERE m.work_order_id=wo.id LOOP
    qty:=round(net*rec.theoretical_qty/wo.planned_quantity_kg,3);
    IF qty>rec.transferred_qty-rec.returned_qty-rec.consumed_qty THEN RAISE EXCEPTION 'İş emrine aktarılan hammadde yetersiz'; END IF;
    PERFORM app_private.stock_change(rec.raw_item_id,rec.lot_code,wh_prod,'n/a',-qty,'production_consumption',carton.barcode,actor_name);
    UPDATE public.work_order_materials SET consumed_qty=consumed_qty+qty WHERE id=rec.id;
   END LOOP;
  END IF;
  FOR item IN SELECT * FROM public.items WHERE sku IN ('AMB-BOBIN','AMB-POS','AMB-KUTU','AMB-ETIKET') ORDER BY sku LOOP
   IF item.sku='AMB-BOBIN' AND accounted=1 THEN CONTINUE; END IF;
   qty:=CASE WHEN item.sku IN ('AMB-BOBIN','AMB-POS') THEN count_b ELSE 1 END;
   FOR lot IN SELECT * FROM public.stock_lots WHERE item_id=item.id AND warehouse_id=wh_raw AND quantity>0 ORDER BY id FOR UPDATE LOOP
    grams:=least(qty,lot.quantity);
    PERFORM app_private.stock_change(item.id,lot.lot_code,wh_raw,'n/a',-grams,'packaging_consumption',carton.barcode,actor_name);
    qty:=qty-grams;
    EXIT WHEN qty=0;
   END LOOP;
   IF qty>0 THEN RAISE EXCEPTION '% ambalaj stoku yetersiz',item.sku; END IF;
  END LOOP;
  PERFORM app_private.stock_change(carton.product_item_id,carton.finished_lot_code,carton.warehouse_id,carton.quality_grade,net,CASE WHEN accounted=0 THEN 'finished_receipt' ELSE 'repack_receipt' END,carton.barcode,actor_name);
  UPDATE public.cartons SET net_weight_kg=net,tare_weight_kg=tare,gross_weight_kg=gross,status='closed',closed_at=now()::text WHERE id=carton.id;
  UPDATE public.bobbins SET output_accounted=1 WHERE carton_id=carton.id;
  RETURN jsonb_build_object('labelUrl','/labels/carton/'||carton.barcode);
 ELSIF parts[2]='cartons' AND parts[4]='cancel' AND verb='POST' THEN
  SELECT * INTO STRICT carton FROM public.cartons WHERE barcode=parts[3] AND status='closed' FOR UPDATE;
  PERFORM app_private.stock_change(carton.product_item_id,carton.finished_lot_code,carton.warehouse_id,carton.quality_grade,-carton.net_weight_kg,'repack_unpack',carton.barcode,actor_name,payload->>'reason');
  INSERT INTO public.packaging_waste(carton_id,stock_lot_id,item_id,quantity,reason,actor,created_at)
  SELECT carton.id,s.id,s.item_id,-m.quantity_delta,coalesce(payload->>'reason','Yeniden paketleme'),actor_name,now()::text
  FROM public.stock_movements m JOIN public.stock_lots s ON s.id=m.stock_lot_id JOIN public.items i ON i.id=s.item_id
  WHERE m.reference_id=carton.barcode AND m.movement_type='packaging_consumption' AND i.sku<>'AMB-BOBIN';
  UPDATE public.cartons SET status='cancelled' WHERE id=carton.id;
  UPDATE public.carton_bobbins SET removed_at=now()::text WHERE carton_id=carton.id AND removed_at IS NULL;
  UPDATE public.bobbins SET carton_id=NULL,status='ready_to_pack' WHERE carton_id=carton.id;
 ELSIF route='/api/sales-orders' AND verb='POST' THEN
  IF coalesce(trim(payload->>'customerName'),'')='' OR coalesce(jsonb_array_length(payload->'lines'),0)=0 THEN RAISE EXCEPTION 'Müşteri ve sipariş satırı girin'; END IF;
  new_id:=nextval(pg_get_serial_sequence('public.sales_orders','id'))::integer;code:='SO-'||new_id;
  INSERT INTO public.sales_orders(id,number,customer_name,created_by,created_at) VALUES(new_id,code,trim(payload->>'customerName'),actor_name,now()::text);
  FOR entry IN SELECT value FROM jsonb_array_elements(payload->'lines') LOOP
   SELECT * INTO STRICT item FROM public.items WHERE sku=entry->>'productSku' AND category='finished_good';
   INSERT INTO public.sales_order_lines(sales_order_id,product_item_id,quality_grade,requested_kg) VALUES(new_id,item.id,entry->>'qualityGrade',(entry->>'requestedKg')::numeric);
  END LOOP;
  RETURN jsonb_build_object('orderId',new_id,'number',code);
 ELSIF parts[2]='sales-order-lines' AND parts[4]='ship' AND verb='POST' THEN
  SELECT * INTO STRICT line_item FROM public.sales_order_lines WHERE id=parts[3]::integer FOR UPDATE;
  IF coalesce(jsonb_array_length(payload->'cartonBarcodes'),0)=0 THEN RAISE EXCEPTION 'Koli okutun'; END IF;
  FOR code IN SELECT upper(trim(value)) FROM jsonb_array_elements_text(payload->'cartonBarcodes') LOOP
   SELECT * INTO STRICT carton FROM public.cartons WHERE barcode=code AND status='closed' FOR UPDATE;
   IF carton.product_item_id<>line_item.product_item_id OR carton.quality_grade<>line_item.quality_grade THEN RAISE EXCEPTION 'Koli sipariş stok veya kalitesine uymuyor'; END IF;
   PERFORM app_private.stock_change(carton.product_item_id,carton.finished_lot_code,carton.warehouse_id,carton.quality_grade,-carton.net_weight_kg,'shipment',code,actor_name);
   INSERT INTO public.shipment_lines(sales_order_line_id,carton_id,shipped_kg,actor,shipped_at) VALUES(line_item.id,carton.id,carton.net_weight_kg,actor_name,now()::text);
   UPDATE public.cartons SET status='shipped' WHERE id=carton.id;
   UPDATE public.bobbins SET status='shipped' WHERE carton_id=carton.id;
   UPDATE public.sales_order_lines SET shipped_kg=shipped_kg+carton.net_weight_kg WHERE id=line_item.id;
  END LOOP;
  UPDATE public.sales_orders SET status=CASE WHEN EXISTS(SELECT 1 FROM public.sales_order_lines WHERE sales_order_id=line_item.sales_order_id AND shipped_kg<requested_kg) THEN 'partially_shipped' ELSE 'shipped' END WHERE id=line_item.sales_order_id;
 ELSE RAISE EXCEPTION 'İşlem bulunamadı: % %',verb,route;
 END IF;
 RETURN jsonb_build_object('message','İşlem kaydedildi');
EXCEPTION WHEN no_data_found THEN RAISE EXCEPTION 'Kayıt bulunamadı veya mevcut aşaması bu işleme uygun değil';
 WHEN unique_violation THEN RAISE EXCEPTION 'Bu kod veya kayıt zaten mevcut';
END $$;
REVOKE ALL ON FUNCTION public.yarn_api(text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.yarn_api(text,text,jsonb) TO authenticated;
COMMIT;
