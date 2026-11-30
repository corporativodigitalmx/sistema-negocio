# Sistema de Negocio

Aplicación React y Vite para la operación comercial y el inventario de Corporativo Digital.

## Portal de clientes y distribuidores

El portal ocupa la entrada principal de la tienda en línea en `/tienda`; `/portal` se conserva como dirección compatible. La antigua vista de catálogo sigue disponible para administración en `/tienda/catalogo`. Los clientes pueden consultar el catálogo, pedir recargas prepago, comprar uno o varios productos en una operación, consultar su historial, accesos, garantías y renovaciones. La administración conserva la aprobación de depósitos, niveles de precio, inventario publicado y seguimiento.

El portal usa el inventario y las funciones de compra ya existentes. La entrega automática se limita a productos publicados con credenciales válidas. Los registros nuevos entran como clientes; administración asigna el nivel de distribuidor. El crédito permanece desactivado por defecto. El acuerdo de Genderson solo se habilita después de que administración verifique su identidad y vincule una única cuenta del portal al registro interno existente.

## Variables del cliente web

Configura la URL y la clave publicable de un proyecto Supabase aislado para desarrollo o preview usando `.env.example` como guía. No pongas claves `service_role` ni credenciales de base de datos en variables `VITE_`.

Vercel marca sus previews con `VERCEL_ENV=preview`; si falta la configuración aislada o apunta al proyecto de producción, el portal muestra una pantalla de preview sin conexión y nunca recurre a producción. El teléfono de soporte configurable por `VITE_SUPPORT_WHATSAPP` usa el número autorizado `527442630170` como valor inicial.

## Migración del portal

`supabase/migrations/20261130155459_client_distributor_portal.sql` amplía el esquema actual. Depende de las tablas, columnas y funciones de tienda, monedero, asignaciones y reportes ya desplegadas en Supabase. El historial que aparece en este repositorio no contiene todas las migraciones aplicadas al proyecto remoto; antes de usar una base limpia, hay que reconciliar y versionar ese baseline. Aplica y valida esta migración primero en una base de preview aislada.

## Desarrollo

```sh
npm ci
npm run lint
npm run build
```

