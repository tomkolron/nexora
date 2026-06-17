'use client';
import { useEffect, useRef, useState } from 'react';
import {
  Button, FormControl, FormLabel, Input,
  Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, Text, useDisclosure,
} from '@chakra-ui/react';
import { useRouter } from 'next/navigation';
import NextLink from 'next/link';
import NavBar from '@/components/NavBar';
import NexoraLogo from '@/components/NexoraLogo';
import LogoutButton from '@/components/LogoutButton';
import MobileTabBar from '@/components/MobileTabBar';
import {
  createTemplate, deleteDevice, deleteTemplate,
  listDevices, listTemplates, Template,
} from '@/lib/api';

export default function RoomsPage() {
  const [rooms, setRooms] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const router = useRouter();
  const { isOpen, onOpen, onClose } = useDisclosure();

  const containerRef = useRef<HTMLDivElement>(null);
  const [isWide, setIsWide] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 560 : true
  );
  useEffect(() => {
    const update = () => setIsWide(window.innerWidth >= 560);
    const obs = new ResizeObserver(update);
    const el = containerRef.current;
    if (el) obs.observe(el);
    update();
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    listTemplates().then(setRooms).finally(() => setLoading(false));
  }, []);

  const handleCreate = async () => {
    if (!name.trim()) return;
    const template = await createTemplate(name.trim());
    setName('');
    onClose();
    router.push(`/rooms/view?id=${template.id}`);
  };

  const handleDelete = async (id: string) => {
    // Delete all devices attached to this room before deleting the room.
    const allDevices = await listDevices();
    const attached = allDevices.filter(d => d.template_id === id);
    await Promise.all(attached.map(d => deleteDevice(d.id)));
    await deleteTemplate(id);
    setRooms(prev => prev.filter(r => r.id !== id));
  };

  const content = loading ? (
    <Text color="#6f7787">Loading…</Text>
  ) : rooms.length === 0 ? (
    <div style={{
      padding: '64px 24px', border: '2px dashed #2c313c',
      borderRadius: 12, textAlign: 'center',
    }}>
      <p style={{ color: '#9aa1ad', margin: '0 0 12px', fontSize: 15 }}>No rooms yet.</p>
      <button onClick={onOpen} style={{
        background: '#a78bfa', color: '#0e0f13', border: 'none', borderRadius: 10,
        padding: '10px 20px', fontSize: 14, fontWeight: 700, cursor: 'pointer',
      }}>
        Create your first room
      </button>
    </div>
  ) : (
    <div style={{
      display: 'grid',
      gridTemplateColumns: isWide ? 'repeat(auto-fill, minmax(260px, 1fr))' : 'repeat(2, 1fr)',
      gap: 12,
    }}>
      {rooms.map(r => (
        <div key={r.id} style={{
          background: '#15171d', border: '2px solid #2c313c', borderRadius: 14,
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
        }}>
          <div style={{ padding: '14px 16px 10px', flex: 1 }}>
            <p style={{ fontWeight: 800, fontSize: 15, color: '#ffffff', margin: '0 0 4px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {r.name}
            </p>
            <p style={{ fontSize: 11, color: '#6f7787', margin: 0, fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {r.id}
            </p>
          </div>
          <div style={{ padding: '0 12px 12px', display: 'flex', gap: 8 }}>
            <NextLink href={`/rooms/view?id=${r.id}`} style={{
              flex: 1, padding: '8px 0', textAlign: 'center', borderRadius: 8,
              background: '#a78bfa', color: '#0e0f13', fontSize: 13, fontWeight: 700,
              textDecoration: 'none',
            }}>
              Open
            </NextLink>
            <button onClick={() => handleDelete(r.id)} style={{
              padding: '8px 12px', borderRadius: 8, background: 'transparent',
              border: '2px solid #2c313c', color: '#9aa1ad', fontSize: 13,
              fontWeight: 700, cursor: 'pointer',
            }}>
              Delete
            </button>
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div ref={containerRef} style={{ background: '#0e0f13', width: '100%' }}>
      {isWide ? (
        <div style={{ minHeight: '100dvh' }}>
          <NavBar />
          <div style={{ padding: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <span style={{ fontSize: 20, fontWeight: 800, color: '#ffffff' }}>Rooms</span>
              <button onClick={onOpen} style={{
                background: '#a78bfa', color: '#0e0f13', border: 'none', borderRadius: 10,
                padding: '9px 18px', fontSize: 14, fontWeight: 700, cursor: 'pointer',
              }}>
                + New room
              </button>
            </div>
            {content}
          </div>
        </div>
      ) : (
        <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {/* Brand row */}
          <div style={{
            padding: '16px 18px 12px', display: 'flex', justifyContent: 'space-between',
            alignItems: 'center', flexShrink: 0, borderBottom: '2px solid #21242c',
          }}>
            <NexoraLogo />
            <LogoutButton />
          </div>

          {/* Scrollable content */}
          <div style={{ flex: 1, overflowY: 'auto', padding: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <span style={{ fontSize: 15, fontWeight: 800, color: '#ffffff' }}>Rooms</span>
              <button onClick={onOpen} style={{
                background: '#a78bfa', color: '#0e0f13', border: 'none', borderRadius: 8,
                padding: '7px 14px', fontSize: 13, fontWeight: 700, cursor: 'pointer',
              }}>
                + New
              </button>
            </div>
            {content}
          </div>

          <MobileTabBar />
        </div>
      )}

      <Modal isOpen={isOpen} onClose={onClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>New room</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <FormControl>
              <FormLabel>Name</FormLabel>
              <Input
                placeholder="e.g. Living Room"
                value={name}
                onChange={e => setName(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && handleCreate()}
                autoFocus
              />
            </FormControl>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="blue" mr={3} onClick={handleCreate} isDisabled={!name.trim()}>Create</Button>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
