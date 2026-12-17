import { Database } from './database';
import { agentIdPattern, AgentTokens } from './hosts/agent-tokens';
import { Settings } from './settings';

// Cấp token agent (24h) cho máy giả lập/kiểm thử, không qua kích hoạt Discord. In JSON
// {agent_id: token} để đưa vào `pc-simulator -tokens <file>`. Chạy cùng DB với server:
//
//   PC_SERVER_DB=data/pc-server-nest.db node dist/src/issue-agent-token.js sim-a-pc01 sim-a-pc02
//
// Agent thật không dùng lệnh này: agent tự xin token sau khi chủ máy đăng nhập Discord trên tray.
export function issueFromCli(databasePath: string, agents: string[]): Record<string, string> {
  for (const agent of agents) {
    if (!agentIdPattern.test(agent)) throw new Error('agent_id không hợp lệ: ' + agent);
  }
  const database = new Database(new Settings('cli', databasePath));
  try {
    const tokens = new AgentTokens(database);
    return Object.fromEntries(agents.map((agent) => [agent, tokens.issue(agent).token]));
  } finally {
    database.onApplicationShutdown();
  }
}

if (require.main === module) {
  try {
    const agents = process.argv.slice(2);
    if (!agents.length) throw new Error('Cần ít nhất một agent_id');
    console.log(JSON.stringify(issueFromCli(process.env.PC_SERVER_DB ?? 'data/pc-server-nest.db', agents), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
