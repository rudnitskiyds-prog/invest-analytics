// Помощник tests/test_deposits_pack_logos.py: JSON-файл (компактный deposits.json) -> unpackDeposits
// из web/lib/deposits.js -> JSON в stdout. Паритет с core.analytics.deposits.unpack_deposits. Сеть не нужна.
//   node tests/web/unpack_deposits_cli.mjs <путь к файлу>
import fs from 'node:fs';
import { unpackDeposits } from '../../web/lib/deposits.js';

const obj = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
process.stdout.write(JSON.stringify(unpackDeposits(obj)));
