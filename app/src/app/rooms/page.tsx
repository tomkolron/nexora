'use client';
import { useEffect, useState } from 'react';
import {
  Button, FormControl, FormLabel, Input,
  Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter,
  ModalHeader, ModalOverlay, Text, useDisclosure,
} from '@chakra-ui/react';
import { useRouter } from 'next/navigation';
import NextLink from 'next/link';
import NavBar from '@/components/NavBar';
import MobileTabBar from '@/components/MobileTabBar';
import { useIsWide } from '@/hooks/useIsWide';
import {
  createTemplate, deleteTemplate, listDevices, listTemplates, Template, updateDevice,
} from '@/lib/api';
import { apiErrorMessage } from '@nexora/ui/lib/apiError';

export default function RoomsPage() {
  const [rooms, setRooms] = useState<Template[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [deviceCounts, setDeviceCounts] = useState<Record<string, number>>({});
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deletingRoom, setDeletingRoom] = useState<Template | null>(null);
  const router = useRouter();
  const { isOpen, onOpen, onClose } = useDisclosure();
  const { isOpen: isDeleteOpen, onOpen: onDeleteOpen, onClose: onDeleteClose } = useDisclosure();

  const isWide = useIsWide(560);

  const loadRooms = async () => {
    try {
      const [tmpl, devs] = await Promise.all([listTemplates(), listDevices().catch(() => [])]);
      setRooms(tmpl);
      const counts: Record<string, number> = {};
      for (const d of devs) if (d.template_id) counts[d.template_id] = (counts[d.template_id] ?? 0) + 1;
      setDeviceCounts(counts);
      setLoadError('');
    } catch (e) {
      setLoadError(apiErrorMessage(e, 'Could not load your rooms'));
    }
  };

  useEffect(() => {
    loadRooms().finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    window.addEventListener('nexora:sync-complete', loadRooms);
    return () => window.removeEventListener('nexora:sync-complete', loadRooms);
  }, []);

  const handleCreate = async () => {
    if (!name.trim() || creating) return;
    setCreating(true); setCreateError('');
    try {
      const template = await createTemplate(name.trim());
      setName('');
      onClose();
      router.push(`/rooms/view?id=${template.id}`);
    } catch (e) {
      setCreateError(apiErrorMessage(e, 'Could not create the room'));
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id: string) => {
    // Unassign (not delete) ESP32 devices from this room before deleting it.
    const allDevices = await listDevices();
    const attached = allDevices.filter(d => d.template_id === id);
    await Promise.all(attached.map(d => updateDevice(d.id, d.name, null)));
    await deleteTemplate(id);
    setRooms(prev => prev.filter(r => r.id !== id));
  };

  const confirmDelete = async () => {
    if (!deletingRoom) return;
    setDeleting(true);
    try {
      await handleDelete(deletingRoom.id);
      onDeleteClose();
      setDeletingRoom(null);
    } catch (e) {
      alert(apiErrorMessage(e, 'Could not delete the room'));
    } finally {
      setDeleting(false);
    }
  };

  const content = loading ? (
    <Text color="#6f7787">Loading…</Text>
  ) : loadError && rooms.length === 0 ? (
    <div style={{ padding: '18px 20px', border: '2px solid #3a1e1e', borderRadius: 12, background: '#1b1217' }}>
      <p style={{ color: '#ef7a6e', margin: '0 0 12px', fontSize: 14 }}>{loadError}</p>
      <button onClick={() => { setLoading(true); loadRooms().finally(() => setLoading(false)); }} style={{
        background: '#a78bfa', color: '#0e0f13', border: 'none', borderRadius: 10,
        padding: '8px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer',
      }}>Retry</button>
    </div>
  ) : rooms.length === 0 ? (
    <div style={{
      padding: '64px 24px', border: '2px dashed #2c313c',
      borderRadius: 12, textAlign: 'center',
    }}>
      <p style={{ color: '#9aa1ad', margin: '0 0 6px', fontSize: 15, fontWeight: 700 }}>No rooms yet</p>
      <p style={{ color: '#6f7787', margin: '0 auto 14px', fontSize: 13, maxWidth: 340 }}>
        A room groups the lights, sensors and other controls you see on the dashboard.
      </p>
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
            <p style={{ fontSize: 12, color: '#6f7787', margin: 0 }}>
              {deviceCounts[r.id]
                ? `${deviceCounts[r.id]} device${deviceCounts[r.id] === 1 ? '' : 's'}`
                : 'No devices yet'}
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
            <button onClick={() => { setDeletingRoom(r); onDeleteOpen(); }} style={{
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
    <div style={{ background: '#0e0f13', width: '100%' }}>
      {isWide ? (
        <div style={{ minHeight: '100dvh' }}>
          <NavBar />
          <div style={{ padding: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <span style={{ fontSize: 22, fontWeight: 800, color: '#ffffff' }}>Rooms</span>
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
          <div style={{
            flex: 1,
            overflowY: 'auto',
            padding: 'calc(24px + env(safe-area-inset-top, 0px)) 16px calc(18px + env(safe-area-inset-bottom, 0px))',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <span style={{ fontSize: 19, fontWeight: 800, color: '#ffffff' }}>Rooms</span>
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
            {createError && <Text color="#ef7a6e" fontSize="sm" mt={3}>{createError}</Text>}
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="purple" mr={3} onClick={handleCreate} isLoading={creating} isDisabled={!name.trim()}>Create</Button>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <Modal isOpen={isDeleteOpen} onClose={onDeleteClose}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Delete room</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            <p style={{ margin: 0, color: '#c6cad4', fontSize: 14 }}>
              Delete <strong style={{ color: '#fff' }}>{deletingRoom?.name}</strong>?
            </p>
            <p style={{ margin: '10px 0 0', color: '#8a919d', fontSize: 13 }}>
              ESP32 devices will be unassigned and remain in your device list. Integration devices will be unassigned and remain available.
            </p>
          </ModalBody>
          <ModalFooter>
            <Button colorScheme="red" mr={3} onClick={confirmDelete} isLoading={deleting}>Delete</Button>
            <Button variant="ghost" onClick={onDeleteClose}>Cancel</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
