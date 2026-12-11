const swaggerDocument = {
  openapi: '3.0.0',
  info: {
    title: 'API REST Híbrida UTXJ - Unidad 3 (PostgreSQL + MongoDB)',
    version: '1.0.0',
    description:
      'API híbrida con autenticación JWT, control de acceso basado en 7 roles (admin, vendedor, comprador, soporte, logistica, auditor, invitado), auditoría dual (tb_logs + col_logs), flujo completo de compra (carrito -> orden -> pago -> envío), consultas cruzadas 360 y simulación masiva.'
  },
  servers: [
    { url: 'http://5.183.9.45:40039', description: 'Servidor VPS Producción' },
    { url: 'http://localhost:40039', description: 'Entorno Local' }
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT'
      }
    }
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/health': {
      get: {
        tags: ['Sistema'],
        summary: 'Verificar estado de la API, PostgreSQL y MongoDB',
        security: [],
        responses: { 200: { description: 'Servicios activos' } }
      }
    },
    '/api/auth/demo-token': {
      post: {
        tags: ['Autenticación & 7 Roles RBAC'],
        summary: 'Generar token JWT de prueba para cualquiera de los 7 roles',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  role: {
                    type: 'string',
                    enum: ['admin', 'vendedor', 'comprador', 'soporte', 'logistica', 'auditor', 'invitado'],
                    default: 'admin'
                  }
                }
              }
            }
          }
        },
        responses: { 200: { description: 'Token JWT generado' } }
      }
    },
    '/api/auth/register': {
      post: {
        tags: ['Autenticación & 7 Roles RBAC'],
        summary: 'Registrar persona y generar su cuenta de usuario vinculada (tb_people + tb_users)',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['given_names', 'gender', 'email', 'nick', 'password'],
                properties: {
                  courtesy_title: { type: 'string', example: 'Ing.' },
                  given_names: { type: 'string', example: 'Aaron Ali' },
                  family_names: { type: 'string', example: 'Carballo Paredes' },
                  birth_date: { type: 'string', format: 'date', example: '2003-05-13' },
                  gender: { type: 'string', example: 'Masculino' },
                  country_code: { type: 'string', example: 'MX' },
                  phone: { type: 'string', example: '7641002030' },
                  email: { type: 'string', example: 'aaron.u3@utxj.edu.mx' },
                  nick: { type: 'string', example: 'aaron_u3' },
                  password: { type: 'string', example: 'Pass1234*' },
                  role: { type: 'string', example: 'comprador' }
                }
              }
            }
          }
        },
        responses: {
          201: { description: 'Persona y usuario creados correctamente' },
          409: { description: 'El correo electrónico ya está registrado' }
        }
      }
    },
    '/api/auth/login': {
      post: {
        tags: ['Autenticación & 7 Roles RBAC'],
        summary: 'Iniciar sesión y obtener JWT',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', example: 'aaron.u3@utxj.edu.mx' },
                  password: { type: 'string', example: 'Pass1234*' }
                }
              }
            }
          }
        },
        responses: { 200: { description: 'Login exitoso' } }
      }
    },
    '/api/auth/me': {
      get: {
        tags: ['Autenticación & 7 Roles RBAC'],
        summary: 'Inspeccionar payload del JWT activo y los 7 roles válidos',
        responses: { 200: { description: 'Perfil del token' } }
      }
    },
    '/api/sql/stats': {
      get: {
        tags: ['PostgreSQL (Relacional)'],
        summary: 'Conteo de registros migrados en PostgreSQL (db_test_7b)',
        responses: { 200: { description: 'Estadísticas SQL' } }
      }
    },
    '/api/sql/people': {
      get: {
        tags: ['PostgreSQL (Relacional)'],
        summary: 'Listar personas (tb_people) junto con su usuario vinculado (tb_users)',
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 25 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } }
        ],
        responses: { 200: { description: 'Listado de personas y usuarios' } }
      },
      post: {
        tags: ['PostgreSQL (Relacional)'],
        summary: 'Crear persona en tb_people y generar automáticamente su usuario en tb_users',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['given_names', 'gender', 'email', 'nick', 'password'],
                properties: {
                  courtesy_title: { type: 'string', example: 'Ing.' },
                  given_names: { type: 'string', example: 'Dara' },
                  family_names: { type: 'string', example: 'Gómez Santos' },
                  birth_date: { type: 'string', format: 'date', example: '2003-08-21' },
                  gender: { type: 'string', example: 'Femenino' },
                  country_code: { type: 'string', example: 'MX' },
                  phone: { type: 'string', example: '7641234567' },
                  email: { type: 'string', example: 'dara.u3@utxj.edu.mx' },
                  nick: { type: 'string', example: 'dara_u3' },
                  password: { type: 'string', example: 'Pass1234*' },
                  role: { type: 'string', example: 'comprador' }
                }
              }
            }
          }
        },
        responses: {
          201: { description: 'Persona creada y usuario generado automáticamente' },
          409: { description: 'Correo duplicado' }
        }
      }
    },
    '/api/sql/products': {
      get: {
        tags: ['PostgreSQL (Relacional)'],
        summary: 'Listar productos de tb_products',
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } }
        ],
        responses: { 200: { description: 'Lista de productos' } }
      },
      post: {
        tags: ['PostgreSQL (Relacional)'],
        summary: 'Crear producto en PostgreSQL (Roles: admin, vendedor)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['SKU', 'name', 'current_price'],
                properties: {
                  SKU: { type: 'string', example: 'SKU-UTXJ-2026' },
                  name: { type: 'string', example: 'Laptop Workstation Híbrida' },
                  description: { type: 'string', example: 'Equipo para pruebas Unidad 3' },
                  current_price: { type: 'number', example: 18500.5 },
                  current_stock: { type: 'integer', example: 25 }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Producto creado' }, 403: { description: 'Rol sin permiso' } }
      }
    },
    '/api/sql/products/{id}': {
      put: {
        tags: ['PostgreSQL (Relacional)'],
        summary: 'Actualizar producto (Roles: admin, vendedor)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  current_price: { type: 'number', example: 17999.0 },
                  current_stock: { type: 'integer', example: 20 }
                }
              }
            }
          }
        },
        responses: { 200: { description: 'Producto actualizado' } }
      },
      delete: {
        tags: ['PostgreSQL (Relacional)'],
        summary: 'Eliminar producto (Solo rol: admin)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Producto eliminado' } }
      }
    },
    '/api/sql/orders': {
      get: {
        tags: ['PostgreSQL (Relacional)'],
        summary: 'Consultar vista analítica vw_resumen_ordenes',
        responses: { 200: { description: 'Órdenes' } }
      }
    },
    '/api/sql/logs': {
      get: {
        tags: ['PostgreSQL (Relacional)'],
        summary: 'Consultar bitácora de auditoría SQL (tb_logs)',
        responses: { 200: { description: 'Logs SQL' } }
      }
    },
    '/api/nosql/reviews': {
      get: {
        tags: ['MongoDB (NoSQL - JSON Schema Estricto)'],
        summary: 'Listar reseñas en col_products_reviews',
        parameters: [{ name: 'productId', in: 'query', schema: { type: 'integer' } }],
        responses: { 200: { description: 'Reseñas' } }
      },
      post: {
        tags: ['MongoDB (NoSQL - JSON Schema Estricto)'],
        summary: 'Insertar reseña validada por $jsonSchema (Roles: admin, comprador)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['pg_product_id', 'rating', 'comment'],
                properties: {
                  pg_product_id: { type: 'integer', example: 1 },
                  rating: { type: 'integer', minimum: 1, maximum: 5, example: 5 },
                  comment: { type: 'string', example: 'Excelente calidad y entrega rápida' }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Reseña creada' } }
      }
    },
    '/api/nosql/reviews/{id}': {
      put: {
        tags: ['MongoDB (NoSQL - JSON Schema Estricto)'],
        summary: 'Actualizar reseña por ObjectId',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  rating: { type: 'integer', example: 4 },
                  comment: { type: 'string', example: 'Comentario editado desde Swagger' }
                }
              }
            }
          }
        },
        responses: { 200: { description: 'Reseña actualizada' } }
      },
      delete: {
        tags: ['MongoDB (NoSQL - JSON Schema Estricto)'],
        summary: 'Eliminar reseña por ObjectId (Roles: admin, soporte)',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Reseña eliminada' } }
      }
    },
    '/api/nosql/tracking': {
      get: {
        tags: ['MongoDB (NoSQL - JSON Schema Estricto)'],
        summary: 'Listar envíos en col_shipment_tracking',
        responses: { 200: { description: 'Tracking' } }
      },
      post: {
        tags: ['MongoDB (NoSQL - JSON Schema Estricto)'],
        summary: 'Registrar guía logística (Roles: admin, logistica)',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  tracking_code: { type: 'string', example: 'TRK-UTXJ-9001' },
                  pg_order_id: { type: 'integer', example: 1 },
                  pg_user_id: { type: 'integer', example: 1 },
                  status: { type: 'string', enum: ['PENDING', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED'] },
                  carrier: { type: 'string', example: 'DHL_EXPRESS' }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Guía registrada' } }
      }
    },
    '/api/nosql/logs': {
      get: {
        tags: ['MongoDB (NoSQL - JSON Schema Estricto)'],
        summary: 'Consultar bitácora de auditoría NoSQL (col_logs)',
        responses: { 200: { description: 'Logs MongoDB' } }
      }
    },
    '/api/hybrid/product-360/{id}': {
      get: {
        tags: ['Operaciones Híbridas (SQL + NoSQL)'],
        summary: 'Vista 360 del producto: ficha en PostgreSQL + reseñas/rating en MongoDB',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', default: 1 } }],
        responses: { 200: { description: 'Respuesta híbrida combinada' } }
      }
    },
    '/api/hybrid/user-360/{id}': {
      get: {
        tags: ['Operaciones Híbridas (SQL + NoSQL)'],
        summary: 'Expediente 360 del usuario: perfil y órdenes SQL + direcciones y envíos NoSQL',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', default: 1 } }],
        responses: { 200: { description: 'Expediente híbrido' } }
      }
    },
    '/api/hybrid/cart/items': {
      post: {
        tags: ['Operaciones Híbridas (SQL + NoSQL)'],
        summary: 'Paso 1 Compra: Crear/usar carrito en tb_carts y agregar producto en tbd_cart_items',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['product_id', 'quantity'],
                properties: {
                  product_id: { type: 'integer', example: 1 },
                  quantity: { type: 'integer', example: 2 }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Producto agregado al carrito (tb_carts + tbd_cart_items)' } }
      }
    },
    '/api/hybrid/cart': {
      get: {
        tags: ['Operaciones Híbridas (SQL + NoSQL)'],
        summary: 'Paso 2 Compra: Ver carrito activo (tb_carts) y sus ítems (tbd_cart_items)',
        responses: { 200: { description: 'Detalle del carrito activo' } }
      }
    },
    '/api/hybrid/checkout': {
      post: {
        tags: ['Operaciones Híbridas (SQL + NoSQL)'],
        summary: 'Paso 3 Compra: Convierte carrito en Orden (tb_orders + tbd_order_items), descuenta stock, registra pago (tb_payments), envío (tb_shipments) y guía en MongoDB',
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  carrier: { type: 'string', example: 'FEDEX_PRIORITY' },
                  currency: { type: 'string', example: 'MXN' }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Compra híbrida completada desde carrito' } }
      }
    },
    '/api/hybrid/simulate-traffic': {
      post: {
        tags: ['Operaciones Híbridas (SQL + NoSQL)'],
        summary: 'Simulación masiva de carga híbrida (Solo rol: admin)',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  count: { type: 'integer', default: 100, minimum: 1, maximum: 500 }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Simulación completada' } }
      }
    }
  }
};

module.exports = swaggerDocument;