import NavBarBase from '@nexora/ui/components/NavBar';

// The web app has no Settings page of its own: its account settings live on Profile.
const WEB_LINKS = [{ href: '/profile', label: 'Settings' }];

export default function NavBar() {
  return <NavBarBase hideDownload extraLinks={WEB_LINKS} />;
}

export * from '@nexora/ui/components/NavBar';
