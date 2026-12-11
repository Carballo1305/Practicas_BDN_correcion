# API REST Híbrida (PostgreSQL + MongoDB) — Unidad 3

**Alumno:** Aarón Paredes Carballo  
**Asignatura:** Bases de Datos NoSQL / Arquitecturas Híbridas — UTXJ  
**Servidor VPS:** `5.183.9.45` | **Puerto API / Swagger:** `40039`  
**Documentación Interactiva:** `http://5.183.9.45:40039/api-docs`

---

## 1. Arquitectura General

El sistema implementa una arquitectura de persistencia políglota desplegada en contenedores Docker independientes conectados mediante redes puente internas (`manualdeinstalacion_default` y `pivot_u2_pivot_net`):

| Componente | Contenedor Docker | Motor / Tecnología | Base de Datos | Puerto |
| :--- | :--- | :--- | :--- | :--- |
| **API Híbrida + Swagger** | `api_hibrida_aaron_paredes` | Node.js 20 + Express + OpenAPI 3.0 | Híbrida | `40039` |
| **Motor Relacional (SQL)** | `postgres_aaron_paredes` | PostgreSQL 15 Alpine | `db_test_7b` (25 tablas + 3 vistas + triggers) | `5432` (interno) |
| **Motor Documental (NoSQL)** | `pivot_U2_mongodb` | MongoDB 7.0 (`$jsonSchema` estricto) | `pivot_db` (4 colecciones) | `27017` (interno) |

---

## 2. Seguridad, Autenticación JWT y 7 Roles RBAC

Todos los endpoints protegidos requieren cabecera `Authorization: Bearer <token>`. El middleware `authorizeRoles` aplica control de acceso basado en 7 roles y registra cada intento denegado (`403`) en ambas bitácoras de auditoría:

1. **`admin`**: Acceso total (CRUD SQL/NoSQL, eliminación, simulación masiva).
2. **`vendedor`**: Creación y actualización de catálogo en PostgreSQL (`tb_products`).
3. **`comprador`**: Consulta de catálogo, creación de reseñas en MongoDB y ejecución de checkout híbrido.
4. **`soporte`**: Gestión de órdenes, devoluciones y moderación/eliminación de reseñas.
5. **`logistica`**: Consulta de órdenes y alta/actualización de guías en `col_shipment_tracking`.
6. **`auditor`**: Lectura de métricas, vistas analíticas y bitácoras (`tb_logs` y `col_logs`).
7. **`invitado`**: Consulta pública de productos y categorías sin permisos de escritura.

---

## 3. Endpoints Principales

### Sistema y Autenticación
- `GET /health` — Verifica conectividad simultánea con PostgreSQL y MongoDB.
- `POST /api/auth/register` — Registra un usuario en `tb_users` con contraseña cifrada (`bcrypt`).
- `POST /api/auth/login` — Autentica credenciales y emite token JWT (`8h`).
- `POST /api/auth/demo-token` — Genera tokens JWT de prueba para cualquiera de los 7 roles.

### Operaciones Relacionales (`PostgreSQL`)
- `GET /api/sql/stats` — Conteo en tiempo real de registros migrados (`tb_users`, `tb_products`, `tb_orders`, `tbd_order_items`, `tb_logs`).
- `GET /api/sql/products` | `POST` | `PUT /:id` | `DELETE /:id` — Gestión de catálogo con triggers automáticos hacia `tb_logs`.
- `GET /api/sql/orders` — Consulta sobre la vista analítica `vw_resumen_ordenes`.
- `GET /api/sql/logs` — Consulta de auditoría relacional (`tb_logs`).

### Operaciones Documentales (`MongoDB`)
- `GET /api/nosql/reviews` | `POST` | `PUT /:id` | `DELETE /:id` — Reseñas en `col_products_reviews` validadas con `$jsonSchema` estricto.
- `GET /api/nosql/tracking` | `POST` — Seguimiento logístico en `col_shipment_tracking`.
- `GET /api/nosql/logs` — Consulta de auditoría documental (`col_logs`).

### Operaciones Híbridas (`PostgreSQL + MongoDB`)
- `GET /api/hybrid/product-360/:id` — Combina ficha y categorías desde `vw_catalogo_productos` (PostgreSQL) con reseñas y promedio de calificación desde `col_products_reviews` (MongoDB).
- `GET /api/hybrid/user-360/:id` — Expediente integral del cliente (perfil y órdenes SQL + direcciones y envíos NoSQL).
- `POST /api/hybrid/checkout` — Transacción ACID en PostgreSQL (crea orden y descuenta inventario) + generación automática de guía de rastreo en MongoDB.
- `POST /api/hybrid/simulate-traffic` — Simulación masiva de tráfico híbrido con auditoría dual.

---

## 4. Despliegue y Ejecución de Pruebas

```bash
# Levantar API Híbrida
docker compose up -d --build

# Ejecutar suite de pruebas automatizadas
node tests/test_api_u3.js