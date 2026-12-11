-- ============================================================================
-- 02_roles_views_triggers.sql
-- Roles RBAC, Vistas Analíticas y Triggers Automáticos hacia tb_logs
-- ============================================================================

-- 1. ROLES DE BASE DE DATOS (7 ROLES)
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'rol_admin') THEN CREATE ROLE rol_admin; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'rol_vendedor') THEN CREATE ROLE rol_vendedor; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'rol_comprador') THEN CREATE ROLE rol_comprador; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'rol_soporte') THEN CREATE ROLE rol_soporte; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'rol_logistica') THEN CREATE ROLE rol_logistica; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'rol_auditor') THEN CREATE ROLE rol_auditor; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'rol_invitado') THEN CREATE ROLE rol_invitado; END IF;
END $$;

GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO rol_admin;
GRANT SELECT, INSERT, UPDATE ON tb_products, tbd_products_categories, tbd_products_users_providers TO rol_vendedor;
GRANT SELECT ON tb_products, tbc_categories, tb_orders TO rol_comprador;
GRANT INSERT ON tb_orders, tbd_order_items, tb_carts, tbd_cart_items TO rol_comprador;
GRANT SELECT, UPDATE ON tb_orders, tb_order_cancellations, tb_returns, tb_refunds TO rol_soporte;
GRANT SELECT, UPDATE ON tb_shipments, tb_orders TO rol_logistica;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO rol_auditor;
GRANT SELECT ON tb_products, tbc_categories TO rol_invitado;

-- 2. VISTAS ANALÍTICAS Y DE SEGURIDAD
CREATE OR REPLACE VIEW vw_usuarios_publicos AS
SELECT "ID", email, nick, roles, status, creation_date, last_login
FROM tb_users;

CREATE OR REPLACE VIEW vw_catalogo_productos AS
SELECT
  p."ID" AS product_id,
  p."SKU",
  p.name,
  p.description,
  p.current_price,
  p.current_stock,
  p.status,
  COALESCE(STRING_AGG(DISTINCT c.name, ', '), 'Sin categoría') AS categorias
FROM tb_products p
LEFT JOIN tbd_products_categories pc ON p."ID" = pc."product_ID"
LEFT JOIN tbc_categories c ON pc."category_ID" = c."ID"
GROUP BY p."ID", p."SKU", p.name, p.description, p.current_price, p.current_stock, p.status;

CREATE OR REPLACE VIEW vw_resumen_ordenes AS
SELECT
  o."ID" AS order_id,
  o.order_number,
  u."ID" AS buyer_id,
  u.nick AS buyer_nick,
  u.email AS buyer_email,
  o.subtotal,
  o.shipping_total,
  o.total_amount,
  o.order_status,
  o.status,
  o.creation_date,
  COUNT(oi."ID") AS total_items
FROM tb_orders o
JOIN tb_users u ON o."buyer_ID" = u."ID"
LEFT JOIN tbd_order_items oi ON o."ID" = oi."seller_order_ID"
GROUP BY o."ID", o.order_number, u."ID", u.nick, u.email, o.subtotal, o.shipping_total, o.total_amount, o.order_status, o.status, o.creation_date;

-- 3. FUNCIÓN TRIGGER DE AUDITORÍA AUTOMÁTICA EN tb_logs
CREATE OR REPLACE FUNCTION fn_audit_sql_changes()
RETURNS TRIGGER AS $$
DECLARE
  v_record_id TEXT;
  v_product_id BIGINT := NULL;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_record_id := OLD."ID"::TEXT;
    IF TG_TABLE_NAME = 'tb_products' THEN v_product_id := OLD."ID"; END IF;
  ELSE
    v_record_id := NEW."ID"::TEXT;
    IF TG_TABLE_NAME = 'tb_products' THEN v_product_id := NEW."ID"; END IF;
  END IF;

  INSERT INTO tb_logs (
    product_id, table_name, operation, db_user, record_id, description, operation_date, operation_status
  ) VALUES (
    v_product_id,
    TG_TABLE_NAME,
    TG_OP,
    CURRENT_USER,
    v_record_id,
    'Trigger automatico: ' || TG_OP || ' ejecutado en ' || TG_TABLE_NAME || ' (ID=' || v_record_id || ')',
    NOW(),
    'SUCCESS'
  );

  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_tb_products ON tb_products;
CREATE TRIGGER trg_audit_tb_products
AFTER INSERT OR UPDATE OR DELETE ON tb_products
FOR EACH ROW EXECUTE FUNCTION fn_audit_sql_changes();

DROP TRIGGER IF EXISTS trg_audit_tb_orders ON tb_orders;
CREATE TRIGGER trg_audit_tb_orders
AFTER INSERT OR UPDATE OR DELETE ON tb_orders
FOR EACH ROW EXECUTE FUNCTION fn_audit_sql_changes();

DROP TRIGGER IF EXISTS trg_audit_tb_users ON tb_users;
CREATE TRIGGER trg_audit_tb_users
AFTER INSERT OR UPDATE OR DELETE ON tb_users
FOR EACH ROW EXECUTE FUNCTION fn_audit_sql_changes();