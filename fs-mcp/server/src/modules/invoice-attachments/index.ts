import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { fsClient } from '../../fs/client.js';
import {
  DELETE_ATTACHMENT_PROPERTIES,
  UPLOAD_SAFETY_TEXT,
  deleteAttachment,
  listAttachments,
  uploadAttachment,
} from '../../plugins/shared/attachments.js';
import { connectionOf } from '../../plugins/shared/query.js';
import { CONNECTION_PROPERTY } from '../../plugins/shared/resource.js';
import { ok } from '../../plugins/shared/result.js';
import type { ToolArgs, ToolResult } from '../../plugins/types.js';

const invoiceProperties = {
  connection: CONNECTION_PROPERTY,
  idfactura: { type: 'integer', description: 'Identificador de la factura (idfactura)' },
} as const;

function invoiceId(args: ToolArgs): number {
  const id = Number(args.idfactura);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error('El argumento idfactura debe ser un entero positivo.');
  }
  return id;
}

function invoiceAttachmentTools(tipo: string, model: string, resource: string): Array<{
  tool: Tool;
  handle: (args: ToolArgs) => Promise<ToolResult>;
}> {
  const createName = `create_archivo_factura_${tipo}`;
  return [
    {
      tool: {
        name: `get_archivos_factura_${tipo}`,
        description: `Lista los archivos adjuntos a una factura de ${tipo} de FacturaScripts.`,
        inputSchema: { type: 'object', properties: invoiceProperties, required: ['idfactura'] },
      },
      async handle(args) {
        const idfactura = invoiceId(args);
        const archivos = await listAttachments(model, idfactura, connectionOf(args));
        return ok({ idfactura, archivos });
      },
    },
    {
      tool: {
        name: createName,
        description: `Sube un archivo local y lo adjunta a una factura de ${tipo} existente. ${UPLOAD_SAFETY_TEXT}`,
        inputSchema: {
          type: 'object',
          properties: {
            ...invoiceProperties,
            ruta: { type: 'string', description: 'Ruta absoluta del archivo local' },
            observaciones: { type: 'string', description: 'Observaciones del adjunto' },
            nick: { type: 'string', description: 'Usuario de FacturaScripts que adjunta el archivo' },
          },
          required: ['idfactura', 'ruta'],
        },
      },
      handle(args) {
        const id = invoiceId(args);
        const connection = connectionOf(args);
        return uploadAttachment(createName, model, id, args, connection, () =>
          fsClient.get(`${resource}/${id}`, undefined, connection),
        );
      },
    },
    {
      tool: {
        name: `delete_archivo_factura_${tipo}`,
        description: `Quita un adjunto de una factura de ${tipo} por idrelacion. Solo borra el archivo si se pide y no tiene otros vínculos.`,
        inputSchema: { type: 'object', properties: DELETE_ATTACHMENT_PROPERTIES, required: ['idrelacion'] },
      },
      handle(args) {
        return deleteAttachment([model], args, connectionOf(args));
      },
    },
  ];
}

const invoiceAttachments = [
  ...invoiceAttachmentTools('proveedor', 'FacturaProveedor', '/facturaproveedores'),
  ...invoiceAttachmentTools('cliente', 'FacturaCliente', '/facturaclientes'),
];

export function registerInvoiceAttachmentTools(tools: Map<string, Tool>): void {
  for (const { tool } of invoiceAttachments) tools.set(tool.name, tool);
}

export async function handleInvoiceAttachmentTool(name: string, args: ToolArgs): Promise<ToolResult | null> {
  return invoiceAttachments.find(({ tool }) => tool.name === name)?.handle(args) ?? null;
}
