import {
  VStack,
  Text,
  Divider,
  Box,
  useColorModeValue,
  Avatar,
  HStack,
  Tooltip,
  IconButton,
  useMediaQuery,
  useColorMode,
} from '@chakra-ui/react';
import { useRouter } from 'next/navigation';
import { useGetUser } from '@/lib/api';
import React from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { 
  faUpload, 
  faCreditCard, 
  faChartLine,
  faSignOutAlt,
  faCog,
  faGlobe,
  faChevronLeft,
  faHome,
  faWallet,
  faPlug,
  faMoon,
  faSun,
  faWandMagicSparkles,
} from '@fortawesome/free-solid-svg-icons';
import SideMenuButton from './SideMenuButton';
import { useModal } from '@/contexts/ModalContext';

type SideMenuProps = {
  is_paying: boolean;
}

function saveCollapseState(isCollapsed: boolean) {
  localStorage.setItem('isCollapsed', isCollapsed.toString());
}

function getCollapseState() {
  return localStorage.getItem('isCollapsed') === 'true';
}

export default function SideMenu({ is_paying }: SideMenuProps) {
  const { data: user, isLoading } = useGetUser();
  const router = useRouter();
  const [isCollapsed, setIsCollapsed] = React.useState(true);
  const [isDesktop] = useMediaQuery('(min-width: 48em)');
  const { isModalOpen } = useModal();
  const { colorMode, toggleColorMode } = useColorMode();

  React.useEffect(() => {
    setIsCollapsed(getCollapseState());
  }, []);

  const handleLogout = async () => {
    try {
      window.location.href = `${process.env.NEXT_PUBLIC_API_URL}/auth/signout`;
    } catch (error) {
      console.error('Error signing out:', error);
      router.push('/login');
    }
  };

  const borderColor = useColorModeValue('gray.200', 'gray.600');
  const headerBg = useColorModeValue('white', 'rgba(26, 32, 44, 0.92)');
  const avatarBg = useColorModeValue('gray.200', 'gray.600');
  const linkHoverBg = useColorModeValue('gray.100', 'gray.700');
  const bgColor = useColorModeValue('white', 'rgba(26, 32, 44, 0.92)');

  const navigationItems = [
    ...(is_paying ? [
      { label: 'Home', icon: faHome, path: '/home' },
      { label: 'Dashboard', icon: faChartLine, path: '/dashboard' },
      { label: 'Accounts', icon: faWallet, path: '/accounts' },
      { label: 'Rules', icon: faWandMagicSparkles, path: '/rules' },
      { label: 'Upload', icon: faUpload, path: '/upload' },
    ] : []),
    ...(!user?.is_paying ? [{ label: 'Pricing', icon: faCreditCard, path: '/checkout' }] : []),
    ...(user?.role === 'admin' ? [
      { label: 'Admin', icon: faGlobe, path: '/admin' },
    ] : []),
  ];

  const handleNavigation = (path: string) => {
    router.push(path);
  };

  const expandedWidth = 240;
  const collapsedWidth = 64;
  const sideOffset = 8; // px
  const contentGutter = 24; // px gap between sidebar and content
  const mobileBarHeight = 56; // px
  const mobileBarOffset = 8; // px

  const goToProfile = () => handleNavigation('/profile');

  React.useEffect(() => {
    // Expose spacing variables depending on layout mode
    if (typeof document !== 'undefined') {
      if (isDesktop) {
        const leftSpace = (isCollapsed ? collapsedWidth : expandedWidth) + sideOffset + contentGutter;
        document.body.style.setProperty('--sidebar-left-space', `${leftSpace}px`);
        document.body.style.setProperty('--bottom-bar-space', '0px');
      } else {
        document.body.style.setProperty('--sidebar-left-space', '0px');
        const bottomSpace = mobileBarHeight + mobileBarOffset * 2;
        document.body.style.setProperty('--bottom-bar-space', `${bottomSpace}px`);
      }
    }
    return () => {
      if (typeof document !== 'undefined') {
        document.body.style.removeProperty('--sidebar-left-space');
        document.body.style.removeProperty('--bottom-bar-space');
      }
    };
  }, [isCollapsed, isDesktop]);

  return (
    <>
    {isDesktop && (
    <Box
      as="nav"
      position="fixed"
      top={sideOffset}
      bottom={sideOffset}
      left={sideOffset}
      alignSelf="stretch"
      width={`${isCollapsed ? collapsedWidth : expandedWidth}px`}
      transition="width 0.2s ease, height 2s"
      border="1px solid"
      borderColor={borderColor}
      bg={bgColor}
      borderRadius="md"
      overflow="hidden"
      boxShadow="md"
      zIndex={5}
      display="flex"
      flexDirection="column"
      data-tour="side-menu"
    >
      <Box
        borderBottom="1px solid"
        borderColor={borderColor}
        bg={headerBg}
        px={2}
        py={4}
        display="flex"
        alignItems="center"
        justifyContent={isCollapsed ? 'center' : 'flex-start'}
      >
        <IconButton
          p={6}
          justifyContent={isCollapsed ? 'center' : 'flex-start'}
          width="full"
          aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          size="sm"
          variant="ghost"
          onClick={() => {
            setIsCollapsed((s) => !s);
            saveCollapseState(!isCollapsed);
          }}
          icon={<FontAwesomeIcon icon={faChevronLeft} style={{ transform: `rotate(${isCollapsed ? -180 : 0}deg)`, transition: 'transform 0.2s ease' }} />}
        />
      </Box>
      <Box px={isCollapsed ? 2 : 4} py={6} overflowY="auto">
        <VStack align="stretch">
          {!isLoading && user && (
            <Box>
              {!isCollapsed ? (
                <>
                  <Text color="gray.500" fontSize="sm">Logged in as</Text>
                  <HStack spacing={3} mt={4}>
                    <Box
                      borderRadius="full"
                      p={1}
                      cursor="pointer"
                      onClick={goToProfile}
                      _hover={{ bg: linkHoverBg }}
                    >
                      <Avatar
                        size="md"
                        name={user.name}
                        src={user.profile_picture || undefined}
                        bg={avatarBg}
                      />
                    </Box>
                    <Text fontSize="lg" fontWeight="bold">{user.name}</Text>
                  </HStack>
                </>
              ) : (
                <HStack justify="center">
                  <Tooltip label="Profile" placement="right">
                    <Box
                      borderRadius="full"
                      p={1}
                      cursor="pointer"
                      onClick={goToProfile}
                      _hover={{ bg: linkHoverBg }}
                    >
                      <Avatar
                        size="sm"
                        name={user.name}
                        src={user.profile_picture || undefined}
                        bg={avatarBg}
                      />
                    </Box>
                  </Tooltip>
                </HStack>
              )}
            </Box>
          )}
        </VStack>
      </Box>
      <Divider borderColor={borderColor} w="full" />
      <Box px={isCollapsed ? 2 : 4} py={6} overflowY="auto">
        <VStack spacing={2} align="stretch">
          <VStack spacing={2} align="stretch">
            {navigationItems.map((item) => {
              const button = (
                <Box key={item.path} data-tour={item.label === 'Upload' ? 'upload-button' : undefined}>
                  <SideMenuButton isCollapsed={isCollapsed} icon={item.icon} tooltip={item.label} text={item.label} colorScheme="gray" onClick={() => handleNavigation(item.path)} />
                </Box>
              );
              return isCollapsed ? (
                <Tooltip key={item.path} label={item.label} placement="right">
                  {button}
                </Tooltip>
              ) : (
                button
              );
            })}
          </VStack>
          </VStack>
      </Box>
      <Box flex={1} />
      <Divider mt={4} borderColor={borderColor} w="full" />
      <Box px={isCollapsed ? 2 : 4} py={6}  alignItems="flex-end">
          <SideMenuButton isCollapsed={isCollapsed} icon={faSignOutAlt} text="Logout" tooltip="Logout" colorScheme="red" onClick={handleLogout} />
      </Box>
    </Box>
    )}
    {!isDesktop && !isModalOpen && (
      <Box
        position="fixed"
        left={mobileBarOffset}
        right={mobileBarOffset}
        bottom={mobileBarOffset}
        height={`${mobileBarHeight}px`}
        border="1px solid"
        borderColor={borderColor}
        bg={bgColor}
        borderRadius="md"
        boxShadow="md"
        zIndex={1000}
        display="flex"
        alignItems="center"
        justifyContent="space-between"
        // px={14}
        overflowX="auto"
      >
        {navigationItems.map((item) => (
          <Tooltip key={item.path} label={item.label} placement="top">
            <IconButton
              aria-label={item.label}
              variant="ghost"
              onClick={() => handleNavigation(item.path)}
              icon={<FontAwesomeIcon icon={item.icon} />}
            />
          </Tooltip>
        ))}
        <Tooltip label="Profile" placement="top">
          <Box
            borderRadius="full"
            p={1}
            cursor="pointer"
            onClick={goToProfile}
            _hover={{ bg: linkHoverBg }}
          >
            <Avatar size="sm" name={user?.name || ''} src={user?.profile_picture || undefined} bg={avatarBg} />
          </Box>
        </Tooltip>
        <Tooltip label={colorMode === 'light' ? "Dark Mode" : "Light Mode"} placement="top">
          <IconButton 
            aria-label="Toggle Theme" 
            variant="ghost" 
            onClick={toggleColorMode} 
            icon={<FontAwesomeIcon icon={colorMode === 'light' ? faMoon : faSun} />} 
          />
        </Tooltip>
        <Tooltip label="Logout" placement="top">
          <IconButton aria-label="Logout" variant="ghost" colorScheme="red" onClick={handleLogout} icon={<FontAwesomeIcon icon={faSignOutAlt} />} />
        </Tooltip>
      </Box>
    )}
    </>
  );
} 