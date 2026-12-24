/**
 * Adjuntos de facturas del core, desde el bundle MCP hasta un FacturaScripts de pega.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { arrancarFsDePega, respuesta } from './fake-fs.mjs';
import { entornoConHome } from './platform.mjs';

const directorio = await mkdtemp(join(tmpdir(), 'fs-mcp-facturas-'));
const ruta = join(directorio, 'factura.pdf');
await writeFile(ruta, 'contenido de prueba');

let respuestas;
const fs = await arrancarFsDePega((req) => {
  const { pathname } = new URL(req.url, 'http://pega');
  return respuestas[`${req.method} ${pathname}`] ?? respuesta(404, { error: 'record-not-found' });
});
const conexiones = join(directorio, 'connections.json');
await writeFile(conexiones, JSON.stringify({
  default: 'pega',
  connections: { pega: { name: 'Pega', url: fs.url, token: 'prueba' } },
}));

const mcp = new Client({ name: 'pruebas-adjuntos', version: '1.0.0' });
const transporte = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
  env: { ...entornoConHome(directorio), FS_CONNECTIONS_FILE: conexiones, FS_DEFAULT_CONNECTION: 'pega' },
  stderr: 'pipe',
});

test.before(async () => {
  await mcp.connect(transporte);
});
test.beforeEach(() => {
  respuestas = {};
  fs.peticiones.length = 0;
});
test.after(async () => {
  await mcp.close();
  await fs.cerrar();
  await rm(directorio, { recursive: true, force: true });
});

async function llamar(name, args) {
  const resultado = await mcp.callTool({ name, arguments: args });
  assert.ok(!resultado.isError, resultado.content[0].text);
  return JSON.parse(resultado.content[0].text);
}

function peticiones() {
  return fs.peticiones.map(({ method, path }) => `${method} ${path.split('?')[0]}`);
}

const archivo = { idfile: 31, filename: 'factura.pdf', mimetype: 'application/pdf', size: 19 };
const endpointRelaciones = '/api/3/attachedfilerelations';
const endpointArchivos = '/api/3/attachedfiles';

for (const [tipo, modelo, recurso, otroModelo] of [
  ['proveedor', 'FacturaProveedor', 'facturaproveedores', 'FacturaCliente'],
  ['cliente', 'FacturaCliente', 'facturaclientes', 'FacturaProveedor'],
]) {
  const listar = `get_archivos_factura_${tipo}`;
  const subir = `create_archivo_factura_${tipo}`;
  const quitar = `delete_archivo_factura_${tipo}`;
  const factura = `GET /api/3/${recurso}/7`;
  const relacion = { id: 8, idfile: archivo.idfile, model: modelo, modelid: 7, modelcode: '7' };

  test(`el bundle registra las tools de adjuntos de factura de ${tipo}`, async () => {
    const { tools } = await mcp.listTools();
    for (const [nombre, obligatorios] of [
      [listar, ['idfactura']],
      [subir, ['idfactura', 'ruta']],
      [quitar, ['idrelacion']],
    ]) {
      const tool = tools.find(({ name }) => name === nombre);
      assert.ok(tool, `falta ${nombre}`);
      assert.deepEqual(tool.inputSchema.required, obligatorios);
    }
    assert.deepEqual(peticiones(), []);
  });

  test(`${subir} comprueba la factura, sube el archivo y crea su relación`, async () => {
    respuestas[factura] = { idfactura: 7 };
    respuestas['POST /api/3/uploadFiles'] = { files: [archivo] };
    respuestas[`POST ${endpointRelaciones}`] = relacion;
    const datos = await llamar(subir, { connection: 'pega', idfactura: '007', ruta, observaciones: 'Copia', nick: 'prueba' });
    assert.deepEqual(peticiones(), [factura, 'POST /api/3/uploadFiles', `POST ${endpointRelaciones}`]);
    assert.deepEqual(datos, { archivo, relacion });

    const [, subida, enlace] = fs.peticiones;
    assert.match(subida.headers['content-type'], /^multipart\/form-data; boundary=/);
    assert.match(subida.body, /name="files\[\]"; filename="factura\.pdf"/);
    assert.match(subida.body, /contenido de prueba/);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(enlace.body)), {
      idfile: '31', model: modelo, modelid: '7', modelcode: '7', observations: 'Copia', nick: 'prueba',
    });
  });

  test(`${subir} no sube nada si falta la factura`, async () => {
    const resultado = await mcp.callTool({ name: subir, arguments: { idfactura: 7, ruta } });
    assert.ok(resultado.isError);
    assert.deepEqual(peticiones(), [factura]);
    assert.match(resultado.content[0].text, /HTTP 404/);
  });

  test(`${subir} rechaza una ruta relativa antes de llamar a la API`, async () => {
    const resultado = await mcp.callTool({ name: subir, arguments: { idfactura: 7, ruta: 'factura.pdf' } });
    assert.ok(resultado.isError);
    assert.deepEqual(peticiones(), []);
    assert.match(resultado.content[0].text, /absoluta/);
  });

  test(`${listar} filtra por modelo e idfactura y devuelve los datos del archivo`, async () => {
    respuestas[`GET ${endpointRelaciones}`] = [{ ...relacion, observations: 'Copia' }];
    respuestas[`GET ${endpointArchivos}/31`] = archivo;
    const datos = await llamar(listar, { idfactura: 7 });
    assert.deepEqual(peticiones(), [`GET ${endpointRelaciones}`, `GET ${endpointArchivos}/31`]);
    const query = new URL(fs.peticiones[0].path, 'http://pega').searchParams;
    assert.equal(query.get('filter[model]'), modelo);
    assert.equal(query.get('filter[modelid]'), '7');
    assert.deepEqual(datos, {
      idfactura: 7,
      archivos: [{ ...archivo, idrelacion: 8, observations: 'Copia', date: null, nick: null, download: null }],
    });
  });

  for (const [caso, borrarArchivo, otrasRelaciones, archivoBorrado] of [
    ['conserva el archivo por defecto', undefined, [], false],
    ['conserva un archivo compartido aunque se pida borrarlo', true, [{ id: 9, model: otroModelo }], false],
    ['borra un archivo sin otras relaciones si se pide', true, [], true],
  ]) {
    test(`${quitar} ${caso}`, async () => {
      const rutaRelacion = `${endpointRelaciones}/8`;
      respuestas[`GET ${rutaRelacion}`] = relacion;
      respuestas[`DELETE ${rutaRelacion}`] = { ok: true };
      respuestas[`GET ${endpointRelaciones}`] = otrasRelaciones;
      respuestas[`DELETE ${endpointArchivos}/31`] = { ok: true };
      const datos = await llamar(quitar, { idrelacion: 8, borrar_archivo: borrarArchivo });
      assert.deepEqual(peticiones(), [
        `GET ${rutaRelacion}`, `DELETE ${rutaRelacion}`,
        ...(borrarArchivo ? [`GET ${endpointRelaciones}`] : []),
        ...(archivoBorrado ? [`DELETE ${endpointArchivos}/31`] : []),
      ]);
      if (borrarArchivo) {
        const query = new URL(fs.peticiones[2].path, 'http://pega').searchParams;
        assert.equal(query.get('filter[idfile]'), '31');
        assert.equal(query.get('limit'), '1');
      }
      assert.deepEqual(datos, { relacion: { ok: true }, archivo_borrado: archivoBorrado });
    });
  }

  test(`${quitar} rechaza una relación de la otra clase de factura`, async () => {
    const lectura = `GET ${endpointRelaciones}/8`;
    respuestas[lectura] = { ...relacion, model: otroModelo };
    const resultado = await mcp.callTool({ name: quitar, arguments: { idrelacion: 8, borrar_archivo: true } });
    assert.ok(resultado.isError);
    assert.deepEqual(peticiones(), [lectura]);
    assert.match(resultado.content[0].text, new RegExp(`no es de ${modelo}`));
  });
}
