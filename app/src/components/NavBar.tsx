import NavBarBase from '@nexora/ui/components/NavBar';

export default function NavBar() {
  // Automations are native-only for now — presence pairing needs a local
  // network address that a browser cannot read.
  return <NavBarBase hideDownload showAutomations />;
}
