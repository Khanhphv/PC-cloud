import { BlockList, isIP } from 'node:net';

const nonPublicIPv4 = new BlockList();
nonPublicIPv4.addSubnet('0.0.0.0', 8);
nonPublicIPv4.addSubnet('10.0.0.0', 8);
nonPublicIPv4.addSubnet('100.64.0.0', 10);
nonPublicIPv4.addSubnet('127.0.0.0', 8);
nonPublicIPv4.addSubnet('169.254.0.0', 16);
nonPublicIPv4.addSubnet('172.16.0.0', 12);
nonPublicIPv4.addSubnet('192.0.0.0', 24);
nonPublicIPv4.addSubnet('192.0.2.0', 24);
nonPublicIPv4.addSubnet('192.168.0.0', 16);
nonPublicIPv4.addSubnet('198.18.0.0', 15);
nonPublicIPv4.addSubnet('198.51.100.0', 24);
nonPublicIPv4.addSubnet('203.0.113.0', 24);
nonPublicIPv4.addSubnet('224.0.0.0', 3);

const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
const nonPublicIPv6 = new BlockList();
nonPublicIPv6.addSubnet('2001:2::', 48, 'ipv6');
nonPublicIPv6.addSubnet('2001:db8::', 32, 'ipv6');
nonPublicIPv6.addSubnet('3fff::', 20, 'ipv6');

export function publicAddress(address: string): string {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  const ip = mapped?.[1] ?? address;
  const family = isIP(ip);
  if (family === 4 && !nonPublicIPv4.check(ip)) return ip;
  if (family === 6 && !ip.includes('%') && globalIPv6.check(ip, 'ipv6') && !nonPublicIPv6.check(ip, 'ipv6')) return ip;
  return '';
}
