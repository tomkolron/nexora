'use client';
// The factory panel (app admins only, see backend/src/admin.rs): flash a unit
// we sell over USB and print its QR label. One click: pick the USB port, the
// server builds (or reuses) the model's firmware with this unit's pins, the
// chip's MAC is read and the images are written, then the unit is registered
// and its setup code shown once, on the label. Chrome on a desktop (Web Serial).

import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '@nexora/ui/lib/api';
import { apiErrorMessage } from '@nexora/ui/lib/apiError';
import { Button, Label, Note, TextInput } from '@nexora/ui/components/AutomationUI';
import { FONT, T } from '@nexora/ui/tokens';

type Part = { key: string; type: string; pin: number; active_low: boolean };
type Model = {
  id: string;
  name: string;
  board: { id: string; label: string; chip: string; flash_baud: number; max_gpio: number; offsets: Record<'bootloader' | 'partitions' | 'app', string> };
  led_pin: number;
  led_active_low: boolean;
  components: Part[];
  /** A wall panel: registered before it's flashed, its setup code in its image (it shows it on its screen). */
  panel: boolean;
};
type Unit = { serial: string; model: string; name: string; pins: Record<string, number>; code: string; setup_url: string; ble_name: string };
type Build = { id: string; status: 'building' | 'ready' | 'failed'; log?: string };

type Phase =
  | { step: 'idle' }
  | { step: 'building' }
  | { step: 'connecting' }
  | { step: 'flashing'; progress: number }
  | { step: 'registering' }
  | { step: 'done'; unit: Unit; qr: string }
  | { step: 'failed'; message: string; log?: string };

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

type SerialLike = { requestPort: () => Promise<unknown> };
const serial = (): SerialLike | undefined =>
  typeof navigator !== 'undefined' ? (navigator as unknown as { serial?: SerialLike }).serial : undefined;

async function firmwareFor(
  model: string, pins: Record<string, number>, activeLow: Record<string, boolean>, onWait: () => void,
  unit?: { mac: string; code: string },
): Promise<Build> {
  let build = (await api.post<Build>('/admin/firmware', { model, pins, active_low: activeLow, ...unit })).data;
  while (build.status === 'building') {
    onWait();
    await sleep(3000);
    build = (await api.get<Build>(`/admin/firmware/${build.id}`)).data;
  }
  return build;
}

async function image(id: string, part: string): Promise<Uint8Array> {
  const res = await api.get<ArrayBuffer>(`/admin/firmware/${id}/${part}`, { responseType: 'arraybuffer' });
  return new Uint8Array(res.data);
}

export default function FactoryPanel() {
  const [models, setModels] = useState<Model[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [modelId, setModelId] = useState('');
  const [pins, setPins] = useState<Record<string, string>>({});
  // On = pin low, for on/off outputs and the status LED.
  const [low, setLow] = useState<Record<string, boolean>>({});
  const [force, setForce] = useState(false);
  const [phase, setPhase] = useState<Phase>({ step: 'idle' });
  const [log, setLog] = useState<string[]>([]);
  const logRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    api.get<Model[]>('/admin/products')
      .then(r => { setModels(r.data); if (r.data[0]) setModelId(r.data[0].id); })
      .catch(() => setMissing(true));
  }, []);

  const model = models?.find(m => m.id === modelId);
  useEffect(() => {
    if (!model) return;
    const defaults: Record<string, string> = { led: String(model.led_pin) };
    for (const c of model.components) defaults[c.key] = String(c.pin);
    setPins(defaults);
    const lows: Record<string, boolean> = { led: model.led_active_low };
    for (const c of model.components) if (c.type === 'toggle') lows[c.key] = c.active_low;
    setLow(lows);
  }, [model]);
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [log]);

  if (missing) return <p style={{ color: T.muted }}>This page could not be found.</p>;
  if (!models || !model) return <p style={{ color: T.faint }}>Loading…</p>;

  const say = (line: string) => setLog(l => [...l.slice(-300), line]);
  const pinNumbers = Object.fromEntries(Object.entries(pins).map(([k, v]) => [k, Number(v)]));
  const pinProblem = (() => {
    // A wall panel has no pins to choose: its board's are fixed (no LED).
    if (model.panel) return null;
    const seen = new Map<number, string>();
    for (const [k, v] of Object.entries(pinNumbers)) {
      if (!Number.isInteger(v) || v < 0 || v > model.board.max_gpio) return `${k}: pick a GPIO from 0 to ${model.board.max_gpio}.`;
      if (seen.has(v)) return `${k} and ${seen.get(v)} can't share GPIO ${v}.`;
      seen.set(v, k);
    }
    return null;
  })();
  const busy = !['idle', 'done', 'failed'].includes(phase.step);
  const noSerial = !serial();

  /** A wall panel: read its MAC, register it (its setup code), then flash
   *  firmware with that code in it, so the panel can show it on its screen. */
  const runPanel = async (port: unknown) => {
    setPhase({ step: 'connecting' });
    const { ESPLoader, Transport } = await import('esptool-js');
    const transport = new Transport(port as ConstructorParameters<typeof Transport>[0], false);
    const terminal = { clean: () => {}, writeLine: (s: string) => say(s), write: (s: string) => say(s) };
    const loader = new ESPLoader({ transport, baudrate: model.board.flash_baud, terminal });
    try {
      const chip = await loader.main();
      say(`Connected: ${chip}`);
      const mac = (await loader.chip.readMac(loader)).toUpperCase();
      say(`MAC ${mac}`);

      setPhase({ step: 'registering' });
      const unit = (await api.post<Unit>('/admin/units', { model: model.id, mac, pins: pinNumbers, active_low: low, force })).data;
      say(`Registered ${unit.serial} as ${unit.ble_name}.`);

      setPhase({ step: 'building' });
      const build = await firmwareFor(model.id, pinNumbers, low, () => {}, { mac, code: unit.code });
      if (build.status === 'failed') {
        setPhase({ step: 'failed', message: 'The server couldn’t prepare the firmware.', log: build.log });
        return;
      }
      const [bootloader, partitions, firmware] = await Promise.all(
        ['bootloader', 'partitions', 'firmware'].map(p => image(build.id, p)),
      );
      say(`Firmware ready (${Math.round(firmware.length / 1024)} KB), with its setup code.`);

      setPhase({ step: 'flashing', progress: 0 });
      const total = bootloader.length + partitions.length + firmware.length;
      const before = [0, bootloader.length, bootloader.length + partitions.length];
      const o = model.board.offsets;
      await loader.writeFlash({
        fileArray: [
          { data: bootloader, address: parseInt(o.bootloader, 16) },
          { data: partitions, address: parseInt(o.partitions, 16) },
          { data: firmware, address: parseInt(o.app, 16) },
        ],
        flashMode: 'dio', flashFreq: '80m', flashSize: 'keep', eraseAll: true, compress: true,
        reportProgress: (i, written) => setPhase({ step: 'flashing', progress: (before[i] + written) / total }),
      });
      await loader.after('hard_reset');
      const qr = await QRCode.toString(unit.setup_url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
      setPhase({ step: 'done', unit, qr });
    } finally {
      await transport.disconnect().catch(() => {});
    }
  };

  const run = async () => {
    setLog([]);
    // Chrome only lets a page ask for a port straight from the click.
    let port: unknown;
    try {
      port = await serial()!.requestPort();
    } catch {
      return; // closed the picker
    }
    try {
      if (model.panel) {
        await runPanel(port);
        return;
      }
      setPhase({ step: 'building' });
      say(`Firmware: ${model.name} with ${Object.entries(pinNumbers).map(([k, v]) => `${k}=GPIO${v}${low[k] ? ' (active low)' : ''}`).join(', ')}`);
      let waited = false;
      const build = await firmwareFor(model.id, pinNumbers, low, () => {
        if (!waited) say('Preparing it on the server…');
        waited = true;
      });
      if (build.status === 'failed') {
        setPhase({ step: 'failed', message: 'The server couldn’t prepare the firmware.', log: build.log });
        return;
      }
      const [bootloader, partitions, firmware] = await Promise.all(
        ['bootloader', 'partitions', 'firmware'].map(p => image(build.id, p)),
      );
      say(`Firmware ready (${Math.round(firmware.length / 1024)} KB).`);

      setPhase({ step: 'connecting' });
      const { ESPLoader, Transport } = await import('esptool-js');
      const transport = new Transport(port as ConstructorParameters<typeof Transport>[0], false);
      const terminal = { clean: () => {}, writeLine: (s: string) => say(s), write: (s: string) => say(s) };
      const loader = new ESPLoader({ transport, baudrate: model.board.flash_baud, terminal });
      let mac: string;
      try {
        const chip = await loader.main();
        say(`Connected: ${chip}`);
        mac = (await loader.chip.readMac(loader)).toUpperCase();
        say(`MAC ${mac}`);

        setPhase({ step: 'flashing', progress: 0 });
        const total = bootloader.length + partitions.length + firmware.length;
        const before = [0, bootloader.length, bootloader.length + partitions.length];
        const o = model.board.offsets;
        await loader.writeFlash({
          fileArray: [
            { data: bootloader, address: parseInt(o.bootloader, 16) },
            { data: partitions, address: parseInt(o.partitions, 16) },
            { data: firmware, address: parseInt(o.app, 16) },
          ],
          flashMode: 'dio', flashFreq: '80m', flashSize: 'keep', eraseAll: true, compress: true,
          reportProgress: (i, written) => setPhase({ step: 'flashing', progress: (before[i] + written) / total }),
        });
        await loader.after('hard_reset');
      } finally {
        await transport.disconnect().catch(() => {});
      }

      // Registered only once it's flashed: a failed flash costs no code.
      setPhase({ step: 'registering' });
      const unit = (await api.post<Unit>('/admin/units', { model: model.id, mac, pins: pinNumbers, active_low: low, force })).data;
      say(`Registered ${unit.serial} as ${unit.ble_name}.`);
      const qr = await QRCode.toString(unit.setup_url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
      setPhase({ step: 'done', unit, qr });
    } catch (e) {
      // Server errors read as such; anything else came from the USB side.
      const fromServer = (e as { isAxiosError?: boolean }).isAxiosError;
      const raw = e instanceof Error ? e.message : String(e);
      const message = fromServer
        ? apiErrorMessage(e, 'The server didn’t answer. Try again.')
        : /open serial port/i.test(raw)
          ? 'Couldn’t open the USB port. Close anything else using it (a serial monitor, another tab). '
            + 'On Linux, your account needs access to it: add a udev rule for Espressif boards (vendor 303a) '
            + 'with TAG+="uaccess", or join the uucp/dialout group.'
          : `USB: ${raw}`;
      setPhase({ step: 'failed', message });
    }
  };

  const status = (() => {
    switch (phase.step) {
      case 'building': return 'Getting the firmware…';
      case 'connecting': return 'Connecting to the chip… (if it hangs, hold BOOT while plugging it in)';
      case 'flashing': return `Flashing… ${Math.round(phase.progress * 100)}%`;
      case 'registering': return 'Registering the unit…';
      default: return null;
    }
  })();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 720 }}>
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #nx-label, #nx-label * { visibility: visible !important; }
          #nx-label { position: fixed; left: 0; top: 0; }
          @page { size: 50mm 24mm; margin: 0; }
        }
      `}</style>
      <div>
        <h1 style={{ fontFamily: FONT.display, fontSize: 28, margin: '0 0 6px', color: T.text, letterSpacing: '-0.02em' }}>Factory</h1>
        <p style={{ margin: 0, color: T.muted, fontSize: 14 }}>
          Flash a unit over USB and print its QR label. The setup code is shown once, here, and never stored.
        </p>
      </div>

      {noSerial && <Note tone="warn">Flashing needs Chrome or Edge on a computer (Web Serial).</Note>}

      <section style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: 18, border: `1px solid ${T.border}`, borderRadius: 14, background: T.surface }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <Label>Product</Label>
          <select
            value={modelId} disabled={busy} onChange={e => setModelId(e.target.value)}
            style={{ padding: '11px 12px', borderRadius: 12, border: `1px solid ${T.border}`, background: T.surface2, color: T.text, fontSize: 14, fontFamily: 'inherit' }}
          >
            {models.map(m => <option key={m.id} value={m.id}>{m.name} · {m.board.label}</option>)}
          </select>
        </div>
        {model.panel ? (
          <Note>
            A wall panel: it's registered first, then flashed with its own setup code, which it shows
            on its screen with the QR code. Its label below has the same code.
          </Note>
        ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 12 }}>
          {[
            ...model.components.map(c => ({ key: c.key, label: `${c.key} (${c.type})`, polarity: c.type === 'toggle' })),
            { key: 'led', label: 'status LED', polarity: true },
          ].map(f => (
            <div key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <Label>{f.label} GPIO</Label>
              <TextInput
                type="number" min={0} max={model.board.max_gpio} disabled={busy}
                value={pins[f.key] ?? ''} onChange={e => setPins(p => ({ ...p, [f.key]: e.target.value }))}
              />
              {f.polarity && (
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: T.muted }}>
                  <input
                    type="checkbox" checked={Boolean(low[f.key])} disabled={busy}
                    onChange={e => setLow(l => ({ ...l, [f.key]: e.target.checked }))}
                  />
                  Active low (on = pin low)
                </label>
              )}
            </div>
          ))}
        </div>
        )}
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, color: T.muted }}>
          <input type="checkbox" checked={force} disabled={busy} onChange={e => setForce(e.target.checked)} />
          Take back a unit that&apos;s in a customer&apos;s home (a refurbished return)
        </label>
        {pinProblem && <Note tone="error">{pinProblem}</Note>}
        <div>
          <Button kind="primary" disabled={busy || noSerial || Boolean(pinProblem)} onClick={run}>
            {phase.step === 'done' ? 'Flash the next unit' : 'Connect & flash'}
          </Button>
        </div>
        {status && <p style={{ margin: 0, color: T.text2, fontSize: 14 }}>{status}</p>}
        {phase.step === 'failed' && <Note tone="error">{phase.message}</Note>}
      </section>

      {phase.step === 'done' && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'flex-start' }}>
          <div
            id="nx-label"
            style={{
              width: '50mm', height: '24mm', boxSizing: 'border-box', padding: '1.5mm', background: '#fff', color: '#000',
              display: 'flex', gap: '2mm', alignItems: 'center', borderRadius: 4, fontFamily: 'Helvetica, Arial, sans-serif',
            }}
          >
            <div style={{ width: '21mm', height: '21mm', flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: phase.qr.replace('<svg', '<svg width="100%" height="100%"') }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8mm', minWidth: 0 }}>
              <span style={{ fontSize: '2.6mm', fontWeight: 700 }}>{phase.unit.name}</span>
              <span style={{ fontSize: '2mm' }}>Scan to set up, or enter</span>
              <span style={{ fontSize: '2.7mm', fontWeight: 700, fontFamily: 'Menlo, monospace', letterSpacing: '0.1mm' }}>{phase.unit.code}</span>
              <span style={{ fontSize: '1.8mm', color: '#444' }}>{phase.unit.ble_name}</span>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <Button kind="primary" onClick={() => window.print()}>Print label</Button>
          </div>
          <p style={{ margin: 0, color: T.muted, fontSize: 13 }}>
            Print it before moving on: the code isn&apos;t kept anywhere. Lost a label? Flash the unit again for a new code.
          </p>
        </section>
      )}

      {(log.length > 0 || phase.step === 'failed') && (
        <pre
          ref={logRef}
          style={{
            margin: 0, maxHeight: 260, overflow: 'auto', padding: 12, borderRadius: 10, background: T.surface2,
            color: T.muted, fontSize: 12, fontFamily: FONT.mono, whiteSpace: 'pre-wrap',
          }}
        >
          {[...log, ...(phase.step === 'failed' && phase.log ? ['', phase.log] : [])].join('\n')}
        </pre>
      )}
    </div>
  );
}
