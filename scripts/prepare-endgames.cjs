const { createHash } = require('node:crypto');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

function prepareEndgames(out = join(__dirname, '../public/endgames-data')) {
  const read = name => JSON.parse(readFileSync(join(__dirname, '../src/xiangqi/endgame', name + '.json'), 'utf8'));
  mkdirSync(out, { recursive: true });
  function emit(name, data) {
    const file = join(out, name);
    if (!existsSync(file) || readFileSync(file, 'utf8') !== data) writeFileSync(file, data);
  }
  function publish(name, value) {
    const body = JSON.stringify(value);
    const hash = createHash('sha256').update(body).digest('hex');
    emit(`${name}-${hash}.json`, body);
    return hash;
  }
  const pack = read('positions');
  const maxPieces = Math.max(...pack.studies.map(s => s.setup.replace(/[0/]/g, '').length));
  const tables = {};
  for (const source of ['data', 'studies', 'horse-guards']) {
    const input = read('tablebase-' + source);
    if (input.version !== 2 || (source !== 'studies' && input.blockSize !== 16384)) throw Error('Unsupported tablebase format');
    for (const [id, table] of Object.entries(input.tables)) {
      if (tables[id]) throw Error('Duplicate material ID ' + id);
      tables[id] = publish(id, { source, table });
    }
  }
  const catalog = { name: pack.name, sha256: pack.sha256, maxPieces, positions: publish('positions', pack), tables };
  emit('catalog.json', JSON.stringify(catalog));
  return catalog;
}

module.exports = { prepareEndgames };
