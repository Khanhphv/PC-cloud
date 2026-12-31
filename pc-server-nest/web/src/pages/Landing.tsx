import { Button } from '@mantine/core';
import { ReactNode, useEffect, useState } from 'react';
import { langChoice, LanguageSwitch, rich } from '../i18n';
import { Brand, Icon } from '../icons';
import { useInfo } from '../info';
import { dashboardHref, t } from '../lib/i18n';
import introPoster from '../assets/gioi-thieu.jpg';
import introVideo from '../assets/gioi-thieu.mp4';

const releasesUrl = 'https://github.com/Khanhphv/pc-cloud/releases';
// Trang giới thiệu ở domain khác web quản lý nên không chung cookie: link phải mang theo ngôn ngữ.
const appHref = () => dashboardHref(langChoice());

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
      <Button component="a" href={href} size="md" color={primary ? undefined : '#f3f1ec'} autoContrast leftSection={<Icon name="download" />}>{t('get.file', { file })}</Button>
      <code className="landing-path">{href}</code>
    </article>
  );
}

// Câu về tiền và lượt thử phải đúng với cấu hình server đang chạy.
const questions = (openSignup: boolean, payments: boolean): Array<[string, ReactNode]> => [
  [t('faq.specs'), t('faq.specsText')],
  [t(payments ? 'faq.noPicturePaid' : 'faq.noPictureTrial'), t('faq.noPictureText')],
  [t('faq.files'), t('faq.filesText')],
  [t('faq.move'), t('faq.moveText')],
  [t('faq.cost'), payments ? t('faq.costPaid') + (openSignup ? ' ' + t('faq.costTrial') : '')
    : openSignup ? `${t('faq.costPilotOpen')} ${t('faq.costTrial')}` : t('faq.costPilotInvite')],
  [t('faq.data'), rich('faq.dataText', { link: <a href="/terms">{t('site.terms')}</a> })],
];

export function LandingPage() {
  const client = useVersion('client');
  const agent = useVersion('agent');
  const { open_signup: openSignup, payments } = useInfo() ?? { open_signup: false, payments: false };
  useEffect(() => { document.title = t('site.title'); }, []);
  const ready = t('pc.ready');
  const renting = t('pc.renting');
  return (
    <div className="landing">
      <header className="landing-bar">
        <Brand large />
        <nav aria-label={t('site.sections')}><a href="#nguoi-choi">{t('site.players')}</a><a href="#chu-may">{t('site.owners')}</a><a href="#tai-ve">{t('site.downloads')}</a><a href="#hoi-dap">{t('site.faq')}</a></nav>
        <div className="landing-account"><LanguageSwitch /><Button component="a" href={appHref()} variant="default">{t('site.login')}</Button></div>
      </header>
      <main>
        <section className="landing-hero">
          <div>
            <span className="landing-tag">Pilot · Windows 10/11</span>
            <h1>{t('hero.title')}</h1>
            <p>{t('hero.text')}</p>
            <div className="landing-actions">
              <Button component="a" href="#tai-ve" size="lg" leftSection={<Icon name="download" />}>{t('hero.download')}</Button>
              <Button component="a" href="#chu-may" size="lg" variant="outline" color="#16150f">{t('hero.rentOut')}</Button>
            </div>
            <p className="landing-note">{t(openSignup ? 'hero.noteOpen' : 'hero.noteInvite')}</p>
          </div>
          <div className="landing-preview" aria-hidden="true">
            <b>{t('nav.host')}</b>
            <div>
              {[['HCM-01', 'green', ready], ['HCM-02', 'blue', renting], ['SG-01', 'yellow', t('pc.cleaning')], ['SG-03', 'blue', renting], ['HN-06', 'green', ready], ['DN-01', 'green', ready]]
                .map(([name, tone, state]) => <span key={name} className={`tone-${tone}`}><b>{name}</b>● {state}</span>)}
            </div>
            <p className="tone-yellow"><Icon name="alert" /><span><b>{t('hero.cleanTitle', { name: 'SG-01' })}</b><br />{t('hero.cleanText')}</span></p>
          </div>
        </section>
        {/* Video nói có lượt đầu miễn phí và tính tiền theo phút: chỉ hiện khi server đang bật cả hai. */}
        {openSignup && payments && (
          <section className="landing-video" aria-label={t('hero.video')}>
            <video controls playsInline preload="none" width={1920} height={1080} poster={introPoster} src={introVideo} aria-label={t('hero.video')} />
            <p className="landing-note">{t('hero.videoNote')}</p>
          </section>
        )}
        <section id="nguoi-choi" className="landing-white">
          <div className="landing-split">
            <div><div className="eyebrow landing-blue">{t('play.eyebrow')}</div><h2>{t('play.title')}</h2><p>{t('play.text')}</p></div>
            <Steps tone="blue" items={[
              [t('play.step1'), t('play.step1Text')],
              [t('play.step2'), t(openSignup ? 'play.step2Open' : 'play.step2Invite')],
              [t('play.step3'), t('play.step3Text')],
            ]} />
          </div>
        </section>
        <section id="chu-may" className="landing-split">
          <div>
            <div className="eyebrow landing-green">{t('own.eyebrow')}</div><h2>{t('own.title')}</h2>
            <p>{t('own.text')}</p>
            <ul className="landing-list">
              {[t('own.point1'), t('own.point2'), t('own.point3'), t('own.point4')]
                .map((text) => <li key={text}><Icon name="check" /><span>{text}</span></li>)}
            </ul>
          </div>
          <Steps tone="green" items={[
            [t('own.step1'), t('own.step1Text')],
            [t('own.step2'), t('own.step2Text')],
            [t('own.step3'), t('own.step3Text')],
          ]} />
        </section>
        <section id="tai-ve" className="landing-dark">
          <div>
            <h2>{t('site.downloads')}</h2>
            <div className="landing-downloads">
              <Download primary eyebrow={t('nav.renterRole')} title={t('get.client')} version={client} href="/download/client" file={t('get.clientFile')}
                text={t('get.clientText')} />
              <Download eyebrow={t('nav.hostRole')} title="PC Cloud Agent" version={agent} href="/download/agent-setup" file="PCCloudAgentSetup.cmd"
                text={t('get.agentText')} />
            </div>
            <p>{rich('get.unsigned', { link: <a href={releasesUrl}>GitHub Releases</a> })}</p>
          </div>
        </section>
        <section id="hoi-dap" className="landing-faq">
          <h2>{t('site.faq')}</h2>
          {questions(openSignup, payments).map(([question, answer], i) => <details key={question} open={i === 0}><summary>{question}</summary><p>{answer}</p></details>)}
        </section>
      </main>
      <footer className="landing-bar"><Brand /><span>{t('site.server')}</span><nav aria-label={t('site.footer')}><a href="/terms">{t('site.terms')}</a><a href={appHref()}>{t('site.login')}</a></nav></footer>
    </div>
  );
}
