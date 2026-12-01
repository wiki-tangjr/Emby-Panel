import { redirect } from 'next/navigation';

export default function LegacyLandingRedirectPage() {
  redirect('/pub');
}
