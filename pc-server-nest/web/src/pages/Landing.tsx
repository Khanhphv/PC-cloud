import { Button } from '@mantine/core';
import { ReactNode, useEffect, useState } from 'react';
import { Brand, Icon } from '../icons';
import { useInfo } from '../info';

const releasesUrl = 'https://github.com/Khanhphv/pc-cloud/releases';
const loginLabel = 'Đăng nhập';

// Phiên bản lấy từ danh mục bản phát hành đã kiểm chữ ký trên server; chưa có thì không hiện số.
function useVersion(component: 'client' | 'agent') {
  const [version, setVersion] = useState('');
  useEffect(() => {
    fetch(`/api/public/updates/${component}`).then((response) => response.ok ? response.json() : undefined)
      .then((data) => setVersion(typeof data?.version === 'string' ? data.version : ''), () => undefined);
  }, [component]);
  return version;
}

function Steps({ tone, items }: { tone: string; items: Array<[string, string]> }) {
  return (
    <ol className={`landing-steps tone-${tone}`}>
      {items.map(([title, text], i) => <li key={title}><span aria-hidden="true">{i + 1}</span><div><b>{title}</b><p>{text}</p></div></li>)}
    </ol>
  );
}

function Download({ eyebrow, title, version, text, file, href, primary }: {
  eyebrow: string; title: string; version: string; text: string; file: string; href: string; primary?: boolean;
}) {
  return (
    <article>
      <header><div><div className="eyebrow">{eyebrow}</div><h3>{title}</h3></div>{version && <code>v{version}</code>}</header>
      <p>{text}</p>
      <Button component="a" href={href} size="md" color={primary ? undefined : '#f3f1ec'} autoContrast leftSection={<Icon name="download" />}>Tải {file}</Button>
      <code className="landing-path">{href}</code>
    </article>
  );
}

// Câu về tiền và lượt thử phải đúng với cấu hình server đang chạy.
const questions = (openSignup: boolean, payments: boolean): Array<[string, ReactNode]> => [
  ['Máy tôi cần mạnh cỡ nào để thuê?', 'Chỉ cần Windows 10/11 x64 và mạng ổn định. Game chạy trên PC của chủ máy, máy bạn chỉ nhận hình. Máy có card đồ hoạ giải mã được video thì mượt hơn; app tự kiểm tra và báo cho bạn.'],
  [payments ? 'Nếu không lên hình thì có mất tiền không?' : 'Nếu không lên hình thì có mất lượt không?', 'Không. Thời gian chỉ bắt đầu tính khi app nhận được hình đầu tiên. Sau khi đã lên hình thì hạn cố định: thoát ra rồi vào lại không được cộng thêm giờ.'],
  ['Người thuê có xem được file của chủ máy không?', 'Có. Trong phiên, người thuê điều khiển chính màn hình Windows đang mở, nên xem được những gì tài khoản Windows đó mở được. PC Cloud chưa tự khoá hay xoá dữ liệu. Nếu cho thuê, hãy dùng tài khoản Windows riêng, không để file hay tài khoản cá nhân trên đó.'],
  ['Gỡ máy hoặc chuyển sang tài khoản khác thế nào?', 'Vào PC của tôi, mở chi tiết máy rồi chọn Gỡ máy (khi không có phiên thuê). Sau đó bấm biểu tượng PC Cloud ở khay hệ thống của PC, chọn Kích hoạt PC và đăng nhập Discord bằng tài khoản mới.'],
  ['Có mất tiền không?', payments
    ? `Có. Bạn nạp tiền vào ví bằng chuyển khoản. Khi thuê, app giữ trước tiền cho thời lượng bạn chọn, kết thúc sớm thì chỉ trừ số phút đã dùng (làm tròn lên từng phút). Tiền trong ví chỉ dùng để thuê máy, không rút ra được.${openSignup ? ' Mỗi tài khoản Discord mới có 1 lượt thử miễn phí.' : ''}`
    : openSignup
    ? 'Đang chạy thử, web chưa thu tiền. Mỗi tài khoản Discord mới có 1 lượt thử miễn phí.'
    : 'Đang chạy thử, web chưa thu tiền. Người thuê cần được quản trị mời và cấp lượt thử.'],
  ['PC Cloud lưu những dữ liệu gì của tôi?', <>Tài khoản Discord, số liệu kỹ thuật của PC cho thuê, lịch sử thuê và nạp tiền. Hình ảnh trong phiên đi thẳng giữa app và PC, không qua máy chủ. Chi tiết và quyền của bạn ở <a href="/terms">Điều khoản sử dụng</a>.</>],
];

export function LandingPage() {
  const client = useVersion('client');
  const agent = useVersion('agent');
  const { open_signup: openSignup, payments } = useInfo() ?? { open_signup: false, payments: false };
  useEffect(() => { document.title = 'PC Cloud · Thuê PC chơi game từ xa'; }, []);
  return (
    <div className="landing">
      <header className="landing-bar">
        <Brand large />
        <nav aria-label="Trang"><a href="#nguoi-choi">Người chơi</a><a href="#chu-may">Chủ máy</a><a href="#tai-ve">Tải về</a><a href="#hoi-dap">Hỏi đáp</a></nav>
        <Button component="a" href="/app/" variant="default">{loginLabel}</Button>
      </header>
      <main>
        <section className="landing-hero">
          <div>
            <span className="landing-tag">Pilot · Windows 10/11</span>
            <h1>Chơi game nặng trên máy nào cũng được.</h1>
            <p>Thuê một PC có GPU NVIDIA theo giờ và stream thẳng về máy bạn. Có PC chơi game nằm không? Cài agent một chạm và cho thuê lúc bạn không dùng.</p>
            <div className="landing-actions">
              <Button component="a" href="#tai-ve" size="lg" leftSection={<Icon name="download" />}>Tải app PC Cloud</Button>
              <Button component="a" href="#chu-may" size="lg" variant="outline" color="#16150f">Tôi muốn cho thuê PC</Button>
            </div>
            <p className="landing-note">{openSignup
              ? 'Đăng nhập bằng Discord. Người mới có 1 lượt thử miễn phí, chỉ tính khi đã lên hình.'
              : 'Đăng nhập bằng Discord. Giai đoạn thử nghiệm: người thuê cần được quản trị mời.'}</p>
          </div>
          <div className="landing-preview" aria-hidden="true">
            <b>PC của tôi</b>
            <div>
              {[['HCM-01', 'green', 'Sẵn sàng'], ['HCM-02', 'blue', 'Đang thuê'], ['SG-01', 'yellow', 'Chờ dọn'], ['SG-03', 'blue', 'Đang thuê'], ['HN-06', 'green', 'Sẵn sàng'], ['DN-01', 'green', 'Sẵn sàng']]
                .map(([name, tone, state]) => <span key={name} className={`tone-${tone}`}><b>{name}</b>● {state}</span>)}
            </div>
            <p className="tone-yellow"><Icon name="alert" /><span><b>SG-01 chờ dọn máy</b><br />Xác nhận sạch để cho thuê tiếp</span></p>
          </div>
        </section>
        <section id="nguoi-choi" className="landing-white">
          <div className="landing-split">
            <div><div className="eyebrow landing-blue">Dành cho người chơi</div><h2>Ba bước là vào game</h2><p>App hiện độ trễ ước tính của từng máy để bạn chọn.</p></div>
            <Steps tone="blue" items={[
              ['Tải app PC Cloud', 'Cài file .msi cho Windows. Bản mới cài đè lên bản cũ.'],
              ['Đăng nhập Discord', openSignup ? 'Không cần tạo tài khoản mới. Lượt thử miễn phí có sẵn.' : 'Không cần tạo tài khoản mới. Gửi Discord ID cho quản trị để được mời.'],
              ['Chọn máy và chơi', 'Giờ chỉ bắt đầu tính khi đã lên hình.'],
            ]} />
          </div>
        </section>
        <section id="chu-may" className="landing-split">
          <div>
            <div className="eyebrow landing-green">Dành cho chủ máy</div><h2>Cho thuê PC lúc bạn không dùng</h2>
            <p>Đặt tên, giá theo giờ và bật tắt cho thuê lúc nào cũng được. Quản lý một hay nhiều máy trên cùng một trang.</p>
            <ul className="landing-list">
              {['Không cần tự mở port: có mạng riêng của PC Cloud khi không kết nối thẳng được.', 'Người thuê chỉ vào được khi có phiên, hết giờ là tự ngắt.',
                'Sau mỗi phiên, máy chờ bạn xác nhận sạch rồi mới cho người tiếp theo.', 'Có bản mới thì PC Cloud cập nhật agent từ xa, bản cài được kiểm chữ ký.']
                .map((text) => <li key={text}><Icon name="check" /><span>{text}</span></li>)}
            </ul>
          </div>
          <Steps tone="green" items={[
            ['Tải bộ cài và nháy đúp', 'Bấm Yes khi Windows hỏi quyền. Bộ cài tự cài agent và Sunshine.'],
            ['Đăng nhập Discord để kích hoạt', 'Trình duyệt tự mở. Không cần token hay chờ duyệt.'],
            ['Đặt giá, bật Mở cho thuê', 'Quản lý máy trên trang PC của tôi.'],
          ]} />
        </section>
        <section id="tai-ve" className="landing-dark">
          <div>
            <h2>Tải về</h2>
            <div className="landing-downloads">
              <Download primary eyebrow="Người thuê" title="App PC Cloud" version={client} href="/download/client" file="app cho Windows"
                text="Windows 10/11 x64. Dùng được tay cầm, bàn phím, chuột." />
              <Download eyebrow="Chủ máy" title="PC Cloud Agent" version={agent} href="/download/agent-setup" file="PCCloudAgentSetup.cmd"
                text="Windows 10/11 x64, GPU NVIDIA, tài khoản Administrator." />
            </div>
            <p>Các file chưa ký Authenticode nên Windows SmartScreen có thể cảnh báo: chọn More info → Run anyway. Mọi bản phát hành ở <a href={releasesUrl}>GitHub Releases</a>.</p>
          </div>
        </section>
        <section id="hoi-dap" className="landing-faq">
          <h2>Hỏi đáp</h2>
          {questions(openSignup, payments).map(([question, answer], i) => <details key={question} open={i === 0}><summary>{question}</summary><p>{answer}</p></details>)}
        </section>
      </main>
      <footer className="landing-bar"><Brand /><span>Máy chủ điều phối đặt tại Singapore</span><nav aria-label="Chân trang"><a href="/terms">Điều khoản sử dụng</a><a href="/app/">{loginLabel}</a></nav></footer>
    </div>
  );
}
