import { createHmac } from 'node:crypto';
import { BlockList, isIPv4, isIPv6 } from 'node:net';

// Kết quả công cụ MCP được gửi tới nhà cung cấp AI, nên mọi chuỗi đi qua đây trước khi rời server. Lọc theo mẫu:
// không bắt được mọi thứ trong log tự do (vd tên người viết thẳng trong tên máy).

const hidden = '[đã che]';
// Trường có tên này thì che cả giá trị, dù giá trị không giống secret.
const secretField = /(?:password|passwd|pwd|secret|token|(?:auth|api|private)[_-]?key)$|^pass$|^pin$/i;

// Địa chỉ không định danh ai trên Internet, cần giữ để chẩn đoán: LAN, loopback, Tailscale (100.64/10), link-local, multicast.
const local = new BlockList();
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]] as const) local.addSubnet(net, prefix, 'ipv4');

export class Redactor {
  constructor(private readonly key: string) {}

  // Che mọi chuỗi trong dữ liệu, rồi mới cắt còn maxLength: cắt trước thì nửa cái token lọt qua bộ lọc.
  // tail: số ký tự cuối phải giữ (bỏ phần giữa).
  value(input: unknown, maxLength = 4000, tail = 0): unknown {
    if (typeof input === 'string') {
      const text = this.text(input);
      return text.length > maxLength ? text.slice(0, maxLength - tail) + '… [đã cắt]' + (tail ? ' …' + text.slice(-tail) : '') : text;
    }
    if (Array.isArray(input)) return input.map((item) => this.value(item, maxLength, tail));
    if (input && typeof input === 'object') {
      return Object.fromEntries(Object.entries(input).map(([key, item]) => [this.text(key), secretField.test(key) ? hidden : this.value(item, maxLength, tail)]));
    }
    return input;
  }

  // Log và crash do máy ngoài gửi lên, node chạy một luồng: mọi regex phải chạy tuyến tính trên chuỗi xấu. Mẫu bắt đầu bằng
  // một lớp ký tự lặp thì phải có lookbehind chặn việc thử lại từ giữa đoạn (test "hostile 16K strings").
  text(input: string): string {
    return input
      .replace(/(cookie["']?\s*:)[^\r\n]+/gi, `$1 ${hidden}`)
      .replace(/(?<![A-Za-z])(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, `$1${hidden}`)
      .replace(/(authorization\\*["']?\s*[:=]\s*\\*["']?Basic\s+)[^\s"'\\]+/gi, `$1${hidden}`)
      .replace(/(?<![A-Za-z])(Basic\s+)[A-Za-z0-9+/=]{16,}/gi, `$1${hidden}`)
      .replace(/(?<![A-Za-z])(?:tskey|hskey|pcmcp)[-_][A-Za-z0-9_-]+/g, hidden)
      .replace(/(?<![\w-])eyJ[\w-]+\.[\w-]+\.[\w-]*/g, hidden)
      .replace(/([?&](?:code|state)=)[^&\s"']+/gi, `$1${hidden}`)
      // Không chặn ranh giới bên trái: access_token, clientSecret, PC_CLOUD_PROXY_SECRET đều phải bắt được.
      .replace(/((?:password|passwd|pwd|secret|token|(?:auth|api|private)[_-]?key|(?<![A-Za-z])pass)\\*["']?\s*[:=]\s*)(?:\\+"[^"\\\r\n]*|\\+'[^'\\\r\n]*|"[^"\r\n]*"|'[^'\r\n]*'|["']?[^\s"',;&}]+)/gi, `$1${hidden}`)
      .replace(/(?<=--[\w-]{0,30}(?:password|passwd|token|secret|key))\s+[^\s-]\S*/gi, ` ${hidden}`)
      .replace(/(?<![A-Za-z])(pin\\*["']?(?:\s*[:=]\s*|\s+)\\*["']?)\d{4}(?!\d)/gi, `$1${hidden}`)
      // App pc-client ghi tên Discord của khách (richpresencemanager.cpp).
      .replace(/(ready for user: )[^\r\n]+/gi, '$1[người dùng]')
      .replace(/(?<![A-Za-z0-9])[0-9a-f]{40,}(?![A-Za-z0-9])/gi, hidden)
      .replace(/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '[email]')
      .replace(/((?<![\\/])[\\/]+(?:Users|home)[\\/]+)(?:[^\\/\r\n"'<>|:*?]|'(?=\p{L}))+/giu, '$1[người dùng]')
      .replace(/(?<!\d)[1-9]\d{16,19}(?!\d)/g, (id) => this.alias('user', id))
      // (?<!(?<![0-9a-z])…): không bắt đầu ở giữa một địa chỉ, nhưng vẫn nhận địa chỉ dính sau nhãn như "MAC:" hay "ip:".
      .replace(/(?<![0-9a-f])(?<!(?<![0-9a-z])[0-9a-f]{2}[:-])(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}(?!\w)(?!:[0-9a-f])/gi, '[mac]')
      .replace(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?!\.?\d)/g, (ip) => this.ipv4(ip, ip))
      // Tên máy của nhà mạng chứa IP: 118-70-67-109.dynamic.fpt.vn.
      .replace(/(?<!\d)(?<!\d-)\d{1,3}(?:-\d{1,3}){3}(?=[.-][a-z])/gi, (name) => this.ipv4(name.replaceAll('-', '.'), name))
      // IPv6 public nằm trong 2000::/3; chỉ nhận dải đó thì "abc::def" trong stack C++ không bị hiểu nhầm.
      .replace(/(?<![0-9a-f])(?<!(?<![0-9a-z])[0-9a-f]{0,4}:)[23][0-9a-f]{3}:[0-9a-f:]{1,45}/gi, (match) => this.ipv6(match));
  }

  // Cùng một người (hoặc IP) luôn ra cùng bí danh, nên AI vẫn nối được các sự kiện với nhau.
  private alias(kind: 'user' | 'ip', value: string): string {
    return kind + '-' + createHmac('sha256', 'mcp-redact:' + this.key).update(value).digest('hex').slice(0, 8);
  }

  private ipv4(address: string, original: string): string {
    return isIPv4(address) && !local.check(address, 'ipv4') ? this.alias('ip', address) : original;
  }

  // Phần cuối có thể là cổng (":41641") hoặc dấu hai chấm của câu: bớt dần từng đoạn tới khi thành địa chỉ.
  private ipv6(match: string): string {
    for (let end = match.length; end > 0; end = match.lastIndexOf(':', end - 1)) {
      const address = match.slice(0, end);
      if (isIPv6(address)) return this.alias('ip', address.toLowerCase()) + match.slice(end);
    }
    return match;
  }
}
