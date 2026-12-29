import { spawnSync } from 'node:child_process';

/** Samsung SEFH/SEFT trailer that a phone adds after a photo. */
export function samsungTail(): Buffer {
  const blocks = [
    { kind: 0x0a01, name: 'Image_UTC_Data', value: Buffer.from('1700000000000') },
    { kind: 0x0aa1, name: 'MCC_Data', value: Buffer.from('440') },
  ];
  const parts = blocks.map(block => {
    const name = Buffer.from(block.name, 'latin1');
    const head = Buffer.alloc(8);
    head.writeUInt16LE(block.kind, 2);
    head.writeUInt32LE(name.length, 4);
    return Buffer.concat([head, name, block.value]);
  });
  const data = Buffer.concat(parts);
  const directory = Buffer.alloc(12 + blocks.length * 12);
  directory.write('SEFH', 0, 'latin1');
  directory.writeUInt32LE(107, 4);
  directory.writeUInt32LE(blocks.length, 8);
  let offset = data.length;
  for (let i = 0; i < blocks.length; i++) {
    const at = 12 + i * 12;
    directory.writeUInt16LE(blocks[i].kind, at + 2);
    directory.writeUInt32LE(offset, at + 4);
    directory.writeUInt32LE(parts[i].length, at + 8);
    offset -= parts[i].length;
  }
  const size = Buffer.alloc(4);
  size.writeUInt32LE(directory.length, 0);
  return Buffer.concat([data, directory, size, Buffer.from('SEFT')]);
}

/** Runs a stored-file check in a child process with a small heap and a 30-second limit. */
export function runStoredFileChild(script: string) {
  return spawnSync(process.execPath, [
    '--max-old-space-size=256', '--no-concurrent-sparkplug', '--no-concurrent-recompilation',
    '--import', 'tsx', '--input-type=module', '-e', script,
  ], { cwd: process.cwd(), env: { ...process.env, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 30_000 });
}
