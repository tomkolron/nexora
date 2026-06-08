'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  Box,
  Button,
  FormControl,
  FormLabel,
  Input,
  VStack,
  HStack,
  Heading,
  Text,
  useToast,
  useColorModeValue,
  Tabs,
  TabList,
  TabPanels,
  Tab,
  TabPanel,
  SlideFade,
  Container,
  Link,
  useMediaQuery,
  useBreakpointValue,
  Alert,
  AlertIcon,
  AlertTitle,
  AlertDescription,
  Badge,
  Icon,
  Checkbox,
  CheckboxGroup,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalCloseButton,
  useDisclosure,
} from '@chakra-ui/react';
import PasswordPolicy, { validatePassword } from '@/components/PasswordPolicy';
import { getUserForLogin } from '@/lib/api';
import { Gift, Clock } from 'lucide-react';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

export type LoginSignupProps = {
  is_signup_param: boolean;
  message?: string | null;
}

export default function LoginSignup({ is_signup_param, message }: LoginSignupProps) {
  const [is_signup, setIsSignup] = useState(is_signup_param);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [tabIndex, setTabIndex] = useState(0);
  const [isPasswordValid, setIsPasswordValid] = useState(false);
  const [isLoginPasswordValid, setIsLoginPasswordValid] = useState(true);
  const [showOtpLoginPanel, setShowOtpLoginPanel] = useState(false);
  const [showOtpSignupPanel, setShowOtpSignupPanel] = useState(false);
  const [otp, setOtp] = useState('');
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  
  // Password reset states
  const [showResetPasswordPanel, setShowResetPasswordPanel] = useState(false);
  const [showResetPasswordOtpPanel, setShowResetPasswordOtpPanel] = useState(false);
  const [resetPassword, setResetPassword] = useState('');
  const [resetPasswordConfirm, setResetPasswordConfirm] = useState('');
  const [isResetPasswordValid, setIsResetPasswordValid] = useState(false);
  const [currency, setCurrency] = useState('$');
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [acceptGoogleTerms, setAcceptGoogleTerms] = useState(false);
  
  const router = useRouter();
  const toast = useToast();

  // Color mode values
  const bgColor = useColorModeValue('gray.50', 'gray.900');
  const boxBgColor = useColorModeValue('white', 'gray.800');
  const textColor = useColorModeValue('gray.800', 'white');
  const subTextColor = useColorModeValue('gray.600', 'gray.400');
  const inputBg = useColorModeValue('white', 'gray.700');
  const inputBorder = useColorModeValue('gray.200', 'gray.600');
  const inputFocusBorder = useColorModeValue('blue.500', 'blue.300');
  const tabSelectedBg = useColorModeValue('blue.50', 'blue.900');
  const tabHoverBg = useColorModeValue('gray.100', 'gray.700');
  const tabBorderColor = useColorModeValue('blue.200', 'blue.700');
  const linkColor = useColorModeValue('blue.500', 'blue.300');

  useEffect(() => {
    if (is_signup) {
      setTabIndex(1);
    }
  }, [is_signup]);

  // Validate password on change
  useEffect(() => {
    setIsPasswordValid(validatePassword(password));
  }, [password]);

  // Validate reset password on change
  useEffect(() => {
    setIsResetPasswordValid(validatePassword(resetPassword));
  }, [resetPassword]);

  // Auto-submit OTP when 6 digits are entered
  useEffect(() => {
    if (otp.length !== 6 || !/^\d{6}$/.test(otp)) return;
    if (showOtpLoginPanel) {
      handleOtpLoginSubmit({ preventDefault: () => {} } as React.FormEvent);
    } else if (showOtpSignupPanel) {
      handleOtpSignupSubmit({ preventDefault: () => {} } as React.FormEvent);
    } else if (showResetPasswordOtpPanel && resetPassword && resetPasswordConfirm && isResetPasswordValid && resetPassword === resetPasswordConfirm) {
      handleResetPasswordOtpSubmit({ preventDefault: () => {} } as React.FormEvent);
    }
  // The handler functions (handleOtp*Submit) are defined later in the file as const
  // arrow functions so TypeScript can't include them in the dep array here.
  // They close over current state and are recreated on every render triggered by
  // the state variables below, so they are always fresh when this effect runs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otp, showOtpLoginPanel, showOtpSignupPanel, showResetPasswordOtpPanel,
      resetPassword, resetPasswordConfirm, isResetPasswordValid]);

  // Check authentication status
  useEffect(() => {
    let isMounted = true;
    let timeoutId: NodeJS.Timeout;

    const checkUser = async () => {
      if (isCheckingAuth) {
        try {
          // Add a small delay to ensure cookies are set
          await new Promise(resolve => setTimeout(resolve, 100));
          const user = await getUserForLogin();
          if (user && isMounted) {
            // Only redirect if we're not already on the home page
            if (window.location.pathname !== '/') {
              router.replace('/');
            }
          }
        } catch (error) {
          // Only log the error, don't redirect
          console.error('Auth check error:', error);
        } finally {
          if (isMounted) {
            setIsCheckingAuth(false);
          }
        }
      }
    };

    // Add a small delay before checking auth
    timeoutId = setTimeout(checkUser, 100);

    return () => {
      isMounted = false;
      clearTimeout(timeoutId);
    };
  }, [router, isCheckingAuth]);

  const GoogleIcon = () => (
    <svg width="20px" height="20px" viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg">
      <g id="Layer_2" data-name="Layer 2">
        <g id="invisible_box" data-name="invisible box">
          <rect width="48" height="48" fill="none"/>
          <rect width="48" height="48" fill="none"/>
        </g>
        <g id="icons_Q2" data-name="icons Q2" fill={textColor}>
          <path d="M24.7,20.5v7.6H35.6a10.9,10.9,0,0,1-10.9,8,12.1,12.1,0,1,1,7.9-21.3l5.6-5.6A20,20,0,1,0,24.7,44c16.8,0,20.5-15.7,18.9-23.5Z"/>
        </g>
      </g>
    </svg>
  );

  const handleTabsChange = (index: number) => {
    setTabIndex(index);
    setIsSignup(index === 1);
  };

  const handlePasswordChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newPassword = e.target.value;
    setPassword(newPassword);
    if (tabIndex === 0) {
      setIsLoginPasswordValid(newPassword.length > 0);
    } else {
      setIsPasswordValid(validatePassword(newPassword));
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!isLoginPasswordValid) {
      toast({
        title: 'Invalid Password',
        description: 'Please enter your password',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      return;
    }

    setIsLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/users/login`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, password }),
      });

      if (!response.ok) {
        const data = await response.json();
        toast({
          title: 'Error',
          description: data.error || 'An error occurred while logging in',
          status: 'error',
          duration: 5000,
          isClosable: true,
        });
        return;
      }

      // Server returns plain text "OTP sent" on success, not JSON
      setShowOtpLoginPanel(true);
    } catch (error) {
      console.error('Login error:', error);
      toast({
        title: 'Connection Error',
        description: 'Failed to connect to the server',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleOtpLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otp) {
      toast({
        title: 'Missing OTP',
        description: 'Please enter the OTP code',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      return;
    }
    setIsLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/users/otp/login`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, otp }),
      });

      if (response.ok) {
        // Wait for the cookie to be set and trigger auth check
        await new Promise(resolve => setTimeout(resolve, 100));
        setIsCheckingAuth(true);
      } else {
        const data = await response.json();
        toast({
          title: 'Invalid OTP',
          description: data.error || 'The OTP code you entered is incorrect or expired.',
          status: 'error',
          duration: 5000,
          isClosable: true,
        });
      }
    } catch (error) {
      console.error('OTP login error:', error);
      toast({
        title: 'Connection Error',
        description: 'Failed to verify OTP',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleOtpSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otp) {
      toast({
        title: 'Missing OTP',
        description: 'Please enter the OTP code',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      return;
    }
    setIsLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/users/otp/signup`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ user: { name, email, password, currency }, otp }),
      });

      if (response.ok) {
        // Wait for the cookie to be set
        await new Promise(resolve => setTimeout(resolve, 100));
        setIsCheckingAuth(true); // Trigger auth check
        router.replace('/');
      } else {
        const data = await response.json();
        toast({
          title: 'Invalid OTP',
          description: data.error || 'The OTP code you entered is incorrect or expired.',
          status: 'error',
          duration: 5000,
          isClosable: true,
        });
      }
    } catch (error) {
      console.error('OTP signup error:', error);
      toast({
        title: 'Connection Error',
        description: 'Failed to verify OTP',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleStartSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name || !email || !password) {
      toast({
        title: 'Missing Information',
        description: 'Please fill in all fields',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      return;
    }
    setIsLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/users`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name, email, password, currency }),
      });

      if (response.ok) {
        setShowOtpSignupPanel(true);
      } else {
        const data = await response.json();
        toast({
          title: 'Error',
          description: data.error || 'An error occurred while creating your account',
          status: 'error',
          duration: 5000,
          isClosable: true,
        });
      }
    } catch (error) {
      console.error('Signup error:', error);
      toast({
        title: 'Connection Error',
        description: 'Failed to connect to the server',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleLogin = () => {
    if (is_signup) {
      // For signup, show terms modal first
      window.location.href = `${API_BASE_URL}/auth/google/signup`;
    } else {
      // For login, go directly
      window.location.href = `${API_BASE_URL}/auth/google/login`;
    }
  };

  // Password reset handlers
  const handleForgotPassword = () => {
    if (!email) {
      toast({
        title: 'Email Required',
        description: 'Please enter your email address first',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      return;
    }
    setShowResetPasswordPanel(true);
  };

  const handleInitiatePasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) {
      toast({
        title: 'Email Required',
        description: 'Please enter your email address',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      return;
    }

    setIsLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/users/reset-password`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email }),
      });

      if (response.ok) {
        setShowResetPasswordPanel(false);
        setShowResetPasswordOtpPanel(true);
        toast({
          title: 'OTP Sent',
          description: 'A verification code has been sent to your email',
          status: 'success',
          duration: 5000,
          isClosable: true,
        });
      } else {
        const data = await response.json();
        toast({
          title: 'Error',
          description: data.error || 'An error occurred while sending the reset code',
          status: 'error',
          duration: 5000,
          isClosable: true,
        });
      }
    } catch (error) {
      console.error('Password reset error:', error);
      toast({
        title: 'Connection Error',
        description: 'Failed to connect to the server',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleResetPasswordOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otp || !resetPassword || !resetPasswordConfirm) {
      toast({
        title: 'Missing Information',
        description: 'Please fill in all fields',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      return;
    }

    if (!isResetPasswordValid) {
      toast({
        title: 'Invalid Password',
        description: 'Please ensure your password meets all requirements',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      return;
    }

    if (resetPassword !== resetPasswordConfirm) {
      toast({
        title: 'Passwords Don\'t Match',
        description: 'Please ensure both passwords are identical',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
      return;
    }

    setIsLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/users/otp/reset-password`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, otp, password: resetPassword }),
      });

      if (response.ok) {
        toast({
          title: 'Password Reset Successful',
          description: 'Your password has been reset successfully. You can now sign in with your new password.',
          status: 'success',
          duration: 5000,
          isClosable: true,
        });
        // Reset all password reset states and go back to login
        setShowResetPasswordPanel(false);
        setShowResetPasswordOtpPanel(false);
        setResetPassword('');
        setResetPasswordConfirm('');
        setOtp('');
        setPassword('');
      } else {
        const data = await response.json();
        toast({
          title: 'Invalid OTP',
          description: data.error || 'The OTP code you entered is incorrect or expired.',
          status: 'error',
          duration: 5000,
          isClosable: true,
        });
      }
    } catch (error) {
      console.error('Password reset OTP error:', error);
      toast({
        title: 'Connection Error',
        description: 'Failed to connect to the server',
        status: 'error',
        duration: 5000,
        isClosable: true,
      });
    } finally {
      setIsLoading(false);
    }
  };
  const isDesktop = useBreakpointValue({ base: false, md: true });

  const handleBackToLogin = () => {
    setShowResetPasswordPanel(false);
    setShowResetPasswordOtpPanel(false);
    setResetPassword('');
    setResetPasswordConfirm('');
    setOtp('');
  };

  const otpPanel = (isLogin: boolean) => (
    <form onSubmit={isLogin ? handleOtpLoginSubmit : handleOtpSignupSubmit} autoComplete="off">
      <VStack spacing={4}>
        <Box textAlign="center">
          <Text color={subTextColor} fontSize="sm">
            We sent a 6-digit code to <strong>{email}</strong>
          </Text>
        </Box>
        <FormControl isRequired>
          <FormLabel color={textColor}>Verification code</FormLabel>
          <Input
            type="text"
            inputMode="numeric"
            name="otp"
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="000000"
            bg={inputBg}
            borderColor={inputBorder}
            _focus={{ borderColor: inputFocusBorder, boxShadow: 'none' }}
            color={textColor}
            maxLength={6}
            textAlign="center"
            letterSpacing="0.4em"
            fontSize="xl"
            autoFocus
          />
        </FormControl>
        <Button
          type="submit"
          colorScheme="blue"
          width="full"
          isLoading={isLoading}
          isDisabled={otp.length !== 6}
        >
          Verify
        </Button>
      </VStack>
    </form>
  );

  const resetPasswordPanel = () => (
    <form onSubmit={handleInitiatePasswordReset} autoComplete="off">
      <VStack spacing={4}>
        <Box textAlign="center">
          <Heading size="md" color={textColor}>Reset Password</Heading>
          <Text color={subTextColor} fontSize="sm" mt={2}>
            Enter your email address and we'll send you a verification code to reset your password.
          </Text>
        </Box>
        
        <FormControl isRequired>
          <FormLabel color={textColor}>Email address</FormLabel>
          <Input
            type="email"
            name="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Enter your email"
            bg={inputBg}
            borderColor={inputBorder}
            _focus={{
              borderColor: inputFocusBorder,
              boxShadow: 'none',
            }}
            color={textColor}
          />
        </FormControl>

        <HStack spacing={4} width="full">
          <Button
            type="submit"
            colorScheme="blue"
            width="full"
            isLoading={isLoading}
            isDisabled={!email}
          >
            Send Reset Code
          </Button>
          <Button 
            onClick={handleBackToLogin}
            variant="outline"
            width="full"
          >
            Back to Login
          </Button>
        </HStack>
      </VStack>
    </form>
  );

  const resetPasswordOtpPanel = () => (
    <form onSubmit={handleResetPasswordOtpSubmit} autoComplete="off">
      <VStack spacing={4}>
        <Box textAlign="center">
          <Heading size="md" color={textColor}>Enter New Password</Heading>
          <Text color={subTextColor} fontSize="sm" mt={2}>
            Enter the verification code sent to your email and create a new password.
          </Text>
        </Box>

        <FormControl isRequired>
          <FormLabel color={textColor}>Verification Code</FormLabel>
          <Input
            type="text"
            name="otp"
            value={otp}
            onChange={(e) => setOtp(e.target.value)}
            placeholder="Enter the 6-digit code"
            bg={inputBg}
            borderColor={inputBorder}
            _focus={{
              borderColor: inputFocusBorder,
              boxShadow: 'none',
            }}
            color={textColor}
            maxLength={6}
            pattern="[0-9]{6}"
          />
        </FormControl>

        <FormControl isRequired>
          <FormLabel color={textColor}>New Password</FormLabel>
          <Input
            type="password"
            name="resetPassword"
            value={resetPassword}
            onChange={(e) => setResetPassword(e.target.value)}
            placeholder="Enter new password"
            bg={inputBg}
            borderColor={inputBorder}
            _focus={{
              borderColor: inputFocusBorder,
              boxShadow: 'none',
            }}
            color={textColor}
            isInvalid={!isResetPasswordValid && resetPassword.length > 0}
          />
          {resetPassword.length > 0 && <PasswordPolicy password={resetPassword} />}
        </FormControl>

        <FormControl isRequired>
          <FormLabel color={textColor}>Confirm New Password</FormLabel>
          <Input
            type="password"
            name="resetPasswordConfirm"
            value={resetPasswordConfirm}
            onChange={(e) => setResetPasswordConfirm(e.target.value)}
            placeholder="Confirm new password"
            bg={inputBg}
            borderColor={inputBorder}
            _focus={{
              borderColor: inputFocusBorder,
              boxShadow: 'none',
            }}
            color={textColor}
            isInvalid={resetPasswordConfirm.length > 0 && resetPassword !== resetPasswordConfirm}
          />
        </FormControl>

        <HStack spacing={4} width="full">
          <Button
            type="submit"
            colorScheme="blue"
            width="full"
            isLoading={isLoading}
            isDisabled={!otp || !isResetPasswordValid || resetPassword !== resetPasswordConfirm}
          >
            Reset Password
          </Button>
          <Button 
            onClick={handleBackToLogin}
            variant="outline"
            width="full"
          >
            Back to Login
          </Button>
        </HStack>
      </VStack>
    </form>
  );

  return (
    <Container maxW="md">
    <Box 
      minH="100vh" 
      display="flex" 
      alignItems="center" 
      justifyContent="center" 
      bg={bgColor}
    >
      <Box
        maxW="md"
        w="full"
        p={8}
        bg={boxBgColor}
        rounded="lg"
        shadow="lg"
      >
        <Tabs 
          isFitted 
          variant="enclosed" 
          onChange={(index) => handleTabsChange(index)}
          index={tabIndex}
        >
          <TabList mb="1em">
            <Tab 
              _selected={{ 
                bg: tabSelectedBg,
                borderColor: tabBorderColor,
                borderBottomWidth: '2px',
              }}
              _hover={{ 
                bg: tabHoverBg,
                transition: 'all 0.3s ease-in-out',
              }}
              transition="all 0.3s ease-in-out"
              borderBottom="1px solid"
              borderColor="transparent"
              py={3}
            >
              Sign In
            </Tab>
            <Tab 
              _selected={{ 
                bg: tabSelectedBg,
                borderColor: tabBorderColor,
                borderBottomWidth: '2px',
              }}
              _hover={{ 
                bg: tabHoverBg,
                transition: 'all 0.3s ease-in-out',
              }}
              transition="all 0.3s ease-in-out"
              borderBottom="1px solid"
              borderColor="transparent"
              py={3}
            >
              Sign Up
            </Tab>
          </TabList>
          <TabPanels>
            <TabPanel>
              <SlideFade in={tabIndex === 0} offsetY="20px" transition={{ enter: { duration: 0.5 } }}>
                <VStack spacing={8} align="stretch">
                  <Box textAlign="center">
                    <Heading size="lg" color={textColor}>Welcome Back</Heading>
                    <Text color={subTextColor}>Sign in to your account</Text>
                  </Box>

                  {!showOtpLoginPanel && !showResetPasswordPanel && !showResetPasswordOtpPanel ? (
                    <form onSubmit={handleLogin} autoComplete="on">
                      <VStack spacing={4}>
                        <FormControl isRequired>
                          <FormLabel color={textColor}>Email address</FormLabel>
                          <Input
                            type="email"
                            name="email"
                            autoComplete="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="Enter your email"
                            bg={inputBg}
                            borderColor={inputBorder}
                            _focus={{
                              borderColor: inputFocusBorder,
                              boxShadow: 'none',
                            }}
                            color={textColor}
                          />
                        </FormControl>

                        <FormControl isRequired>
                          <FormLabel color={textColor}>Password</FormLabel>
                          <Input
                            type="password"
                            name="password"
                            autoComplete="current-password"
                            value={password}
                            onChange={handlePasswordChange}
                            placeholder="Enter your password"
                            bg={inputBg}
                            borderColor={inputBorder}
                            _focus={{
                              borderColor: inputFocusBorder,
                              boxShadow: 'none',
                            }}
                            color={textColor}
                            isInvalid={!isLoginPasswordValid && password.length > 0}
                          />
                        </FormControl>

                        <Box width="full" textAlign="left">
                          <Link
                            color={linkColor}
                            fontSize="sm"
                            onClick={handleForgotPassword}
                            _hover={{ textDecoration: 'underline' }}
                            cursor="pointer"
                          >
                            Forgot Password?
                          </Link>
                        </Box>

                        <HStack spacing={4} width="full">
                          <Button
                            type="submit"
                            colorScheme="blue"
                            width="full"
                            isLoading={isLoading}
                            isDisabled={!isLoginPasswordValid}
                          >
                            Sign in
                          </Button>
                          <Button 
                            onClick={handleGoogleLogin}
                            variant="outline"
                            width="full"
                            leftIcon={<GoogleIcon />}
                          >
                            {isDesktop && 'With Google'}
                          </Button>
                        </HStack>
                      </VStack>
                    </form>
                  ) : showOtpLoginPanel ? (
                    otpPanel(true)
                  ) : showResetPasswordPanel ? (
                    resetPasswordPanel()
                  ) : showResetPasswordOtpPanel ? (
                    resetPasswordOtpPanel()
                  ) : null}
                </VStack>
              </SlideFade>
            </TabPanel>
            <TabPanel>
              <SlideFade in={tabIndex === 1} offsetY="20px" transition={{ enter: { duration: 0.5 } }}>
                <VStack spacing={8} align="stretch">
                  <Box textAlign="center">
                    <Heading size="lg" color={textColor}>Create Account</Heading>
                    <Text color={subTextColor}>Sign up to get started</Text>
                  </Box>
                  
                  {/* Free Trial Banner */}
                  <Alert status="success" borderRadius="md" bg={useColorModeValue('green.50', 'green.900')}>
                    <AlertIcon />
                    <Box>
                      <HStack spacing={2} mb={1}>
                        <Icon as={Gift} color="green.500" boxSize={4} />
                        <AlertTitle fontSize="md">14-Day Free Trial Included!</AlertTitle>
                      </HStack>
                    </Box>
                  </Alert>
                  {message === 'account_not_found' && (
                    <Alert status="info" mb={4} borderRadius="md" flexDirection="column">
                      <AlertIcon />
                      <AlertTitle fontSize="sm">Account not found!</AlertTitle>
                    </Alert>
                  )}
                  {!showOtpSignupPanel ? (
                    <form onSubmit={handleStartSignup} autoComplete="on">
                      <VStack spacing={4}>
                        <FormControl isRequired>
                          <FormLabel color={textColor}>Name</FormLabel>
                          <Input
                            type="text"
                            name="name"
                            autoComplete="name"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="Enter your name"
                            bg={inputBg}
                            borderColor={inputBorder}
                            _focus={{
                              borderColor: inputFocusBorder,
                              boxShadow: 'none',
                            }}
                            color={textColor}
                          />
                        </FormControl>

                        <FormControl isRequired>
                          <FormLabel color={textColor}>Email address</FormLabel>
                          <Input
                            type="email"
                            name="email"
                            autoComplete="email"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="Enter your email"
                            bg={inputBg}
                            borderColor={inputBorder}
                            _focus={{
                              borderColor: inputFocusBorder,
                              boxShadow: 'none',
                            }}
                            color={textColor}
                          />
                        </FormControl>

                        <FormControl isRequired>
                          <FormLabel color={textColor}>Password</FormLabel>
                          <Input
                            type="password"
                            name="password"
                            autoComplete="new-password"
                            value={password}
                            onChange={handlePasswordChange}
                            placeholder="Create a password"
                            bg={inputBg}
                            borderColor={inputBorder}
                            _focus={{
                              borderColor: inputFocusBorder,
                              boxShadow: 'none',
                            }}
                            color={textColor}
                            isInvalid={!isPasswordValid && password.length > 0}
                          />
                          {password.length > 0 && <PasswordPolicy password={password} />}
                        </FormControl>

                        <FormControl isRequired>
                          <FormLabel color={textColor}>Currency</FormLabel>
                          <select
                            value={currency}
                            onChange={(e) => setCurrency(e.target.value)}
                            style={{
                              width: '100%',
                              padding: '8px 12px',
                              borderRadius: '6px',
                              border: `1px solid`,
                              background: 'transparent',
                              color: 'inherit',
                              fontSize: '16px',
                            }}
                          >
                            <option value="$">$ USD — US Dollar</option>
                            <option value="₪">₪ ILS — Israeli Shekel</option>
                            <option value="€">€ EUR — Euro</option>
                            <option value="£">£ GBP — British Pound</option>
                          </select>
                        </FormControl>

                        <FormControl isRequired>
                          <Checkbox
                            isChecked={acceptTerms}
                            onChange={(e) => setAcceptTerms(e.target.checked)}
                            colorScheme="blue"
                            size="md"
                          >
                            <Text fontSize="sm" color={textColor}>
                              I agree to the{' '}
                              <Link href="/terms" color="blue.500" textDecoration="underline">
                                Terms of Service
                              </Link>
                              {' '}and{' '}
                              <Link href="/privacy" color="blue.500" textDecoration="underline">
                                Privacy Policy
                              </Link>
                            </Text>
                          </Checkbox>
                        </FormControl>

                        <HStack spacing={4} width="full">
                          <Button
                            type="submit"
                            colorScheme="blue"
                            width="full"
                            isLoading={isLoading}
                            isDisabled={!isPasswordValid || !acceptTerms}
                          >
                            Sign up
                          </Button>
                          <Button 
                            onClick={handleGoogleLogin}
                            variant="outline"
                            width="full"
                            leftIcon={<GoogleIcon />}
                            isDisabled={!acceptTerms}
                          >
                            {isDesktop && 'With Google'}
                          </Button>
                        </HStack>
                      </VStack>
                    </form>
                  ) : (
                    otpPanel(false)
                  )}
                </VStack>
              </SlideFade>
            </TabPanel>
          </TabPanels>
        </Tabs>
      </Box>
    </Box>
    </Container>
  );
}