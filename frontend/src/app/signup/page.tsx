'use client';

import LoginSignup from "@/components/LoginSignup";
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

function SignupPageContent() {
  const searchParams = useSearchParams();
  const message = searchParams.get('message');

  return (
    <LoginSignup is_signup_param={true} message={message} />
  );
}

export default function SignupPage() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <SignupPageContent />
    </Suspense>
  );
} 