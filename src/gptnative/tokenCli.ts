import path from 'node:path';
import { PROJECT_ROOT, getEnv } from '../config/env.js';
import { ExecExchange } from './exchange.js';

/**
 * CF-09.7: управление токенами обмена (запускается владельцем в оболочке Railway: `node dist/gptnative/tokenCli.js issue|list|revoke <id>`).
 * В базе хранятся только хеши; открытый токен печатается один раз при выдаче и не попадает в Telegram и журналы.
 */
const env = getEnv();
const x = new ExecExchange(path.join(path.resolve(PROJECT_ROOT, env.CF_DATA_DIR), 'cf09', 'exchange'));
const [cmd, arg] = process.argv.slice(2);
if (cmd === 'issue' && arg === '--raw') { process.stdout.write(`${x.issueToken('vm').token}\n`); }
else if (cmd === 'issue') { const t = x.issueToken(arg ?? 'agent'); console.log(`Токен ${t.id} (показан один раз, сохраните в хранилище секретов VM):\n${t.token}`); }
else if (cmd === 'list') console.log(JSON.stringify(x.listTokens(), null, 2));
else if (cmd === 'revoke' && arg) console.log(x.revokeToken(arg) ? `Токен ${arg} отозван` : 'токен не найден');
else { console.error('Использование: tokenCli issue [заметка | --raw: только токен в stdout, для передачи по конвейеру] | list | revoke <id>'); process.exit(2); }
