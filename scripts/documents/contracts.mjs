const heading = text => ({ type: 'heading', text });
const paragraph = text => ({ type: 'text', text });
const code = (data, lang = 'json') => ({ type: 'code', lang, text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) });
const table = (header, rows) => ({ type: 'table', rows: [header, ...rows] });

function typeName(schema = {}) {
  if (schema.$ref) return schema.$ref.split('/').at(-1);
  if (schema.items) return `${typeName(schema.items)}[]`;
  if (schema.enum) return schema.enum.join(' / ');
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.allOf) return schema.allOf.map(typeName).join(' + ');
  if (schema.oneOf || schema.anyOf) return (schema.oneOf ?? schema.anyOf).map(typeName).join(' / ');
  return [schema.type || 'any', schema.format].filter(Boolean).join(' · ');
}

function details(schema) {
  return [typeName(schema), schema.nullable && '可为空', schema.minimum != null && `≥ ${schema.minimum}`,
    schema.maximum != null && `≤ ${schema.maximum}`, schema.minLength != null && `最短 ${schema.minLength}`,
    schema.maxLength != null && `最长 ${schema.maxLength}`, schema.description].filter(Boolean).join('，');
}

export function contract(spec) {
  function resolve(item) {
    if (!item.$ref) return item;
    const match = /^#\/components\/(parameters|schemas|responses|requestBodies)\/([\w-]+)$/.exec(item.$ref);
    const value = match && spec.components[match[1]]?.[match[2]];
    if (!value) throw Error(`无效的契约引用：${item.$ref}`);
    return value;
  }
  const schemas = spec.components.schemas;
  const prefix = spec.servers[0].url;
  if (prefix !== '/api/v1') throw Error('请审核新的接口前缀');
  const sections = [];
  for (const [path, resource] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(resource)) {
      if (!/^(get|post|put|patch|delete|head|options|trace)$/.test(method)) continue;
      const endpoint = `${method.toUpperCase()} ${prefix}${path}`;
      const security = op.security ?? spec.security ?? [];
      const access = !security.length ? '无需登录' : security.some(s => !Object.keys(s).length) ? '可匿名访问' : '需要登录';
      const blocks = [code(endpoint, 'http'), paragraph(`${op.operationId} · ${access}`)];
      if (op.description) blocks.push(paragraph(op.description));
      const params = new Map();
      for (const item of [...resource.parameters ?? [], ...op.parameters ?? []]) {
        const p = resolve(item);
        params.set(`${p.in}:${p.name}`, [p.name, p.in, p.required ? '是' : '否', [details(p.schema), p.description].filter(Boolean).join('，')]);
      }
      if (params.size) blocks.push(heading('请求参数'), table(['名称', '位置', '必填', '类型与说明'], params.values()));
      if (op.requestBody) {
        const body = resolve(op.requestBody);
        blocks.push(heading(`请求体${body.required ? '（必填）' : ''}`));
        for (const [mime, { schema }] of Object.entries(body.content)) {
          blocks.push(paragraph(`${mime} · ${typeName(schema)}`), code(resolve(schema)));
        }
      }
      blocks.push(heading('响应'), table(['状态码', '说明', '响应模型'], Object.entries(op.responses).map(([status, value]) => {
        const response = resolve(value);
        const models = Object.values(response.content ?? {}).map(({ schema }) => typeName(schema));
        return [status, response.description, models.join(' / ') || '无'];
      })));
      for (const [status, value] of Object.entries(op.responses)) {
        const json = resolve(value).content?.['application/json'];
        if (json?.schema && !json.schema.$ref) blocks.push(heading(`${status} 响应结构`), code(json.schema));
      }
      sections.push({ title: op.summary || endpoint, operation: op.operationId, blocks });
    }
  }
  const operations = sections.length;
  for (const [name, schema] of Object.entries(schemas)) {
    sections.push({ title: `模型 · ${name}`, blocks: [code(schema)] });
  }
  const intro = [paragraph(`OpenAPI ${spec.openapi} · v${spec.info.version} · ${operations} 个操作 · ${Object.keys(schemas).length} 个模型`),
    paragraph(spec.info.description.trim())];
  return { intro, sections, related: [] };
}

export function example(data) {
  const names = { create: '创建请求', snapshot: '批次快照', pages: '分页事件', expected: '预期棋谱与评分' };
  return { intro: [], related: ['api-arena'], sections: Object.entries(names).map(([key, title]) => {
    if (!data[key]) throw Error(`联调样例缺少 ${key}`);
    return { title: `${title} · ${key}`, blocks: [code(data[key])] };
  }) };
}
