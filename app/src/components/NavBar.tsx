import NavBarBase from '@nexora/ui/components/NavBar';

const APP_LINKS = [{ href: '/settings', label: 'Settings' }];

export default function NavBar() {
  return <NavBarBase hideDownload extraLinks={APP_LINKS} />;
}
