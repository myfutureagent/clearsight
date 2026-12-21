import Image from 'next/image';

export function Card({ items, user, ...rest }) {
  const isSmall = items.length < 3; // comparison, not a tag
  return (
    <div className="card" onClick={() => open()}>
      <img src="/hero.png" />
      <img src={user.avatar} alt={user.name} />
      <Image src="/logo.svg" width={40} height={40} />
      <a href="/more">Learn more</a>
      <a href="/profile" aria-label="Your profile"><Icon /></a>
      <button onClick={save}></button>
      <button onClick={save}>{t('save')}</button>
      <input type="text" placeholder="Search" />
      <input {...rest} />
      <label htmlFor="q">Query</label>
      <input id="q" />
      {items.map((i) => <img key={i.id} src={i.src} />)}
      <span tabIndex={5}>Odd</span>
      <p style={{ color: '#999999', backgroundColor: '#ffffff' }}>Faint</p>
      <h4>{title}</h4>
      {/* <img src="ignored.png" /> */}
      {/* clearsight-disable-next-line img-alt */}
      <img src="/tracking-pixel.gif" />
    </div>
  );
}
