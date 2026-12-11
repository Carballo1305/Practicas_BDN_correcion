// Reaplica los esquemas de 02 a una base que ya existe.
// Se mantiene por compatibilidad con instalaciones previas.
load('/docker-entrypoint-initdb.d/02_collections_schemas.js');
print('09_fix_validators completado: validadores int/double y additionalProperties aplicados.');
