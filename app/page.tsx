'use client';

import { useEffect, useState } from 'react';
import * as Ably from 'ably';

// Jedyny wyświetlany czujnik: DevEUI z Embedded LNS (wielkość liter bez znaczenia).
const SENSOR_DEV_EUI = '647fda0000022646'; // Czujnik-Swiatla
const FLOOR_LABEL = 'Piętro I';
const TOILET_LABEL = 'Toaleta';

// Progi napięcia baterii czujnika (orientacyjne, w woltach)
const BATTERY_LOW_V = 2.7;
const BATTERY_CRITICAL_V = 2.5;

interface SensorTelemetry {
  illuminance: number;
  isOccupied: boolean;
  timestamp: string;
  sensorId?: string;
  sensorName?: string;
  batteryV?: number;
  temperature?: number;
  humidity?: number;
}

function isOptionalNumber(v: unknown): boolean {
  return v === undefined || v === null || typeof v === 'number';
}

function parseSensorTelemetry(raw: unknown): SensorTelemetry | null {
  let value: unknown = raw;

  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      console.error('[toilet-channel] Nie udało się sparsować danych z Ably jako JSON:', raw);
      return null;
    }
  }

  const v = value as SensorTelemetry;
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof v.illuminance !== 'number' ||
    typeof v.isOccupied !== 'boolean' ||
    typeof v.timestamp !== 'string' ||
    (v.sensorId !== undefined && typeof v.sensorId !== 'string') ||
    !isOptionalNumber(v.batteryV) ||
    !isOptionalNumber(v.temperature) ||
    !isOptionalNumber(v.humidity)
  ) {
    console.error('[toilet-channel] Otrzymano dane o nieoczekiwanym kształcie:', raw);
    return null;
  }

  return v;
}

function batteryInfo(v?: number): { text: string; className: string } | null {
  if (typeof v !== 'number') return null;
  const volts = `${v.toFixed(2)} V`;
  if (v < BATTERY_CRITICAL_V) {
    return { text: `Bateria czujnika: ${volts} – wymień`, className: 'text-rose-400' };
  }
  if (v < BATTERY_LOW_V) {
    return { text: `Bateria czujnika: ${volts} – niska`, className: 'text-amber-400' };
  }
  return { text: `Bateria czujnika: ${volts}`, className: 'text-zinc-500' };
}

function fmt(v: number | null | undefined, digits: number, unit: string): string {
  return typeof v === 'number' ? `${v.toFixed(digits)} ${unit}` : '--';
}

function ToiletTile({ label, data }: { label: string; data?: SensorTelemetry }) {
  const isOccupied = data?.isOccupied ?? false;
  const battery = batteryInfo(data?.batteryV);

  const stats: { name: string; value: string }[] = [
    { name: 'Temperatura', value: fmt(data?.temperature, 1, '°C') },
    { name: 'Wilgotność', value: fmt(data?.humidity, 1, '%') },
    { name: 'Ostatni odczyt', value: data ? new Date(data.timestamp).toLocaleTimeString() : '--:--:--' },
  ];

  return (
    <div className="w-full bg-zinc-900 border border-zinc-800 rounded-3xl p-8 shadow-2xl flex flex-col items-center text-center">
      <h2 className="text-lg font-semibold text-zinc-300 mb-6">{label}</h2>

      {/* Wskaźnik stanu toalety */}
      <div className="relative mb-6">
        <div
          className={`w-32 h-32 rounded-full flex items-center justify-center transition-all duration-500 ${
            !data
              ? 'bg-zinc-800 text-zinc-500'
              : isOccupied
              ? 'bg-rose-500/20 text-rose-500 shadow-[0_0_50px_rgba(244,63,94,0.35)]'
              : 'bg-emerald-500/20 text-emerald-400 shadow-[0_0_50px_rgba(52,211,153,0.35)]'
          }`}
        >
          <span className="text-5xl">{!data ? '⏳' : isOccupied ? '🔴' : '🟢'}</span>
        </div>
      </div>

      <p className="text-3xl font-extrabold tracking-tight mb-2">
        {!data ? 'Oczekiwanie...' : isOccupied ? '🚽 Zajęte :( 🚽' : '🚽 Wolne 🚽'}
      </p>
      <p className="text-sm text-zinc-400 mb-8">
        {!data
          ? 'Pobieranie ostatniego stanu...'
          : isOccupied
          ? 'Światło włączone'
          : 'Światło wyłączone'}
      </p>

      {/* Parametry czujnika */}
      <div className="w-full grid grid-cols-1 sm:grid-cols-3 gap-3 pt-6 border-t border-zinc-800">
        {stats.map((s) => (
          <div key={s.name} className="bg-zinc-950/60 rounded-2xl p-4 border border-zinc-800/80">
            <span className="text-xs text-zinc-500 block mb-1">{s.name}</span>
            <span className="text-lg font-bold font-mono text-zinc-200">{s.value}</span>
          </div>
        ))}
      </div>

      {/* Stan baterii czujnika */}
      <p className={`mt-4 text-xs ${battery ? battery.className : 'text-zinc-600'}`}>
        {battery ? battery.text : 'Bateria czujnika: --'}
      </p>
    </div>
  );
}

export default function Home() {
  const [reading, setReading] = useState<SensorTelemetry | undefined>(undefined);
  const [isConnected, setIsConnected] = useState<boolean>(false);

  useEffect(() => {
    let closed = false;

    // Łączenie przez serverless token auth bez ujawniania klucza API w przeglądarce
    const client = new Ably.Realtime({
      authUrl: '/api/ably-token',
    });

    // rewind pobiera ostatnie wiadomości z kanału, żeby od razu pokazać stan czujnika.
    // Na kanale publikuje kilka czujników (każdy co ~60 s), więc bierzemy maksymalne 100.
    const channel = client.channels.get('toilet-channel', {
      params: { rewind: '100' },
    });

    client.connection.on('connected', () => setIsConnected(true));
    client.connection.on('disconnected', () => setIsConnected(false));
    client.connection.on('failed', () => setIsConnected(false));

    channel
      .subscribe('light-update', (message: Ably.Message) => {
        const telemetry = parseSensorTelemetry(message.data);
        if (!telemetry) return;
        if (telemetry.sensorId?.toLowerCase() !== SENSOR_DEV_EUI) return;

        setReading((prev) => ({
          ...telemetry,
          // część wiadomości nie zawiera baterii/temperatury/wilgotności – zostaw ostatnią znaną wartość
          batteryV: telemetry.batteryV ?? prev?.batteryV,
          temperature: telemetry.temperature ?? prev?.temperature,
          humidity: telemetry.humidity ?? prev?.humidity,
        }));
      })
      .catch((err: unknown) => {
        // Zamknięcie klienta w trakcie dołączania do kanału (np. podwójny mount
        // w React StrictMode w trybie dev) odrzuca obietnicę attach – to nie jest błąd.
        if (closed) return;
        console.error('[toilet-channel] Nie udało się zasubskrybować kanału:', err);
      });

    return () => {
      closed = true;
      channel.unsubscribe();
      client.close();
    };
  }, []);

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col items-center justify-center p-6 select-none font-sans">
      <h1 className="text-3xl font-extrabold tracking-tight mb-1">Stan łazienki</h1>
      <p className="text-sm font-semibold text-zinc-400 mb-4">{FLOOR_LABEL}</p>

      {/* Status połączenia z brokerem */}
      <div className="flex items-center gap-2 mb-8 bg-zinc-800/60 px-3 py-1.5 rounded-full border border-zinc-700/50">
        <span
          className={`w-2.5 h-2.5 rounded-full transition-all duration-300 ${
            isConnected ? 'bg-emerald-500 shadow-[0_0_8px_#10b981]' : 'bg-amber-500 animate-pulse'
          }`}
        />
        <span className="text-xs font-medium text-zinc-400">
          {isConnected ? 'Połączono na żywo' : 'Łączenie z brokerem...'}
        </span>
      </div>

      <div className="w-full max-w-xl">
        <ToiletTile label={TOILET_LABEL} data={reading} />
      </div>
    </main>
  );
}
