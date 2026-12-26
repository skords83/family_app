'use client';

import { useState, useEffect } from 'react';

interface WeatherHourly {
  time: string;
  temperature: number;
  apparentTemperature: number;
  precipitationProbability: number;
  weathercode: number;
}

interface WeatherData {
  temperature: number;
  apparentTemperature: number;
  precipitationProbability: number;
  weathercode: number;
  windspeed: number;
  hourly?: WeatherHourly[];
}

interface WeatherWidgetProps {
  data?: WeatherData;
  degraded?: boolean;
  fetched_at?: string;
  loading?: boolean;
  variant?: 'card' | 'header';
}

function getWeatherIcon(code: number): { icon: string; color: string } {
  if (code === 0) return { icon: 'ti-sun', color: '#e0a020' };
  if (code <= 3) return { icon: 'ti-cloud', color: 'var(--family-text2)' };
  if (code <= 48) return { icon: 'ti-cloud-fog', color: 'var(--family-text3)' };
  if (code <= 67) return { icon: 'ti-cloud-rain', color: '#378ADD' };
  if (code <= 77) return { icon: 'ti-snowflake', color: '#93c5fd' };
  if (code <= 82) return { icon: 'ti-cloud-rain', color: '#378ADD' };
  if (code <= 99) return { icon: 'ti-cloud-storm', color: '#378ADD' };
  return { icon: 'ti-temperature', color: 'var(--family-text3)' };
}

function getWeatherDesc(code: number): string {
  if (code === 0) return 'Klar';
  if (code <= 3) return 'Leicht bewölkt';
  if (code <= 48) return 'Neblig';
  if (code <= 67) return 'Regen';
  if (code <= 77) return 'Schnee';
  if (code <= 82) return 'Schauer';
  if (code <= 99) return 'Gewitter';
  return 'Unbekannt';
}

function formatTime(isoTime: string): string {
  return new Date(isoTime).getHours().toString().padStart(2, '0') + ':00';
}

function isStale(fetchedAt?: string, maxAgeMs = 60 * 60 * 1000): boolean {
  if (!fetchedAt) return false;
  return Date.now() - new Date(fetchedAt).getTime() > maxAgeMs;
}

export default function WeatherWidget({ data, degraded, fetched_at, loading, variant = 'card' }: WeatherWidgetProps) {
  // currentHour only available after hydration — null prevents server/client mismatch
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const stale = degraded || isStale(fetched_at, 15 * 60_000);

  // Filter hourly: from now onward, next 6 entries
  // Works across midnight because backend provides forecast_days=2
  const hourlyItems = now !== null && data
    ? (data.hourly ?? [])
        .filter(h => { const at = new Date(h.time).getTime(); return at >= now - 30 * 60 * 1000 && at <= now + 6 * 60 * 60 * 1000; })
        .slice(0, 6)
    : [];

  const showFeelsLike =
    !!data &&
    data.apparentTemperature !== undefined &&
    Math.round(data.apparentTemperature) !== Math.round(data.temperature);

  // ─────────────────────────────────────────────────────────
  // HEADER-VARIANTE — horizontal, kompakt, alle Infos erhalten
  // ─────────────────────────────────────────────────────────
  if (variant === 'header') {
    if (loading) return <span className="dashboard-weather">Wetter wird geladen …</span>;
    if (!data) return <span className="dashboard-weather">Wetterdaten nicht verfügbar</span>;
    const feels = Number.isFinite(data.apparentTemperature) ? data.apparentTemperature : data.temperature;
    const evening = now !== null && Number(new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' }).format(now)) >= 18;
    const tomorrowMorning = evening && now !== null ? (data.hourly ?? []).filter(h => {
      const hour = Number(new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' }).format(new Date(h.time)));
      return new Date(h.time).getTime() > now && hour >= 6 && hour <= 9;
    }).slice(0, 4) : [];
    const forecast = tomorrowMorning.length ? tomorrowMorning : hourlyItems;
    const temps = [...(tomorrowMorning.length ? [] : [feels]), ...forecast.map(h => h.apparentTemperature).filter(Number.isFinite)];
    const rain = Math.max(...(tomorrowMorning.length ? [0] : [data.precipitationProbability || 0]), ...forecast.map(h => h.precipitationProbability || 0));
    const low = temps.length ? Math.min(...temps) : feels;
    const clothing = low <= 3 ? 'Warme Jacke und Mütze' : low <= 12 ? 'Warme Jacke' : low <= 18 ? 'Leichte Jacke' : 'Leichte Kleidung';
    const rainCodes = [51,53,55,56,57,61,63,65,66,67,80,81,82,95,96,99];
    const wet = rain >= 50 || (tomorrowMorning.length ? tomorrowMorning.some(h => rainCodes.includes(h.weathercode)) : rainCodes.includes(data.weathercode));
    return (
      <div className="dashboard-weather">
        <i className={`ti ${getWeatherIcon(data.weathercode).icon}`} aria-hidden="true" style={{ fontSize: 32, color: getWeatherIcon(data.weathercode).color }} />
        <strong className="dashboard-temperature">{Math.round(data.temperature)}°</strong>
        <div className="dashboard-weather-copy">
          <strong>{stale ? 'Wetterdaten prüfen' : (tomorrowMorning.length ? 'Morgen: ' : '') + clothing + (wet ? ' · Regenschutz' : '')}</strong>
          <small>{getWeatherDesc(data.weathercode)}{showFeelsLike ? ' · gefühlt ' + Math.round(feels) + '°' : ''}{rain > 0 ? ' · ' + (tomorrowMorning.length ? 'morgen ' : '') + 'Regen ' + Math.round(rain) + '%' : ''}{data.windspeed >= 40 ? ' · starker Wind' : ''}</small>
          {stale && <small role="status">Wetter möglicherweise veraltet</small>}
        </div>
      </div>
    );
  }

  // ─────────────────────────────────────────────────────────
  // KARTEN-VARIANTE (unverändert) — z.B. für eine Wetter-Unterseite
  // ─────────────────────────────────────────────────────────
  const card = {
    background: 'var(--family-surface)',
    border: '0.5px solid var(--family-line)',
    borderRadius: 16,
    padding: 18,
  };

  if (loading) return (
    <div style={{ ...card, height: 180 }} className="animate-pulse">
      <div style={{ background: 'var(--family-surface3)', borderRadius: 6, height: 14, width: 96, marginBottom: 12 }} />
      <div style={{ background: 'var(--family-surface3)', borderRadius: 6, height: 48, width: 128, marginBottom: 12 }} />
      <div style={{ background: 'var(--family-surface3)', borderRadius: 6, height: 14 }} />
    </div>
  );

  if (!data) return (
    <div style={{ ...card, height: 180, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <p className="text-sm font-sans" style={{ color: 'var(--family-text3)' }}>Wetterdaten nicht verfügbar</p>
    </div>
  );

  return (
    <div style={card}>
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <h3
          className="text-[10px] font-sans font-semibold uppercase tracking-wider"
          style={{ color: 'var(--family-text3)' }}
        >
          Wetter
        </h3>
        <div className="flex items-center gap-1.5">
          {(fetched_at || degraded) && (
            <>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: stale ? '#e0a020' : '#3a9a6e',
                  flexShrink: 0,
                  display: 'inline-block',
                }}
              />
              <span className="text-[10px] font-sans" style={{ color: 'var(--family-text3)' }}>
                {degraded ? (fetched_at ? 'Abruf gestört' : 'nicht verfügbar') : stale ? 'veraltet' : 'aktuell'}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Main temperature */}
      <div className="flex items-center gap-4 mb-3">
        <i className={`ti ${getWeatherIcon(data.weathercode).icon} text-5xl`} aria-hidden="true" style={{ color: getWeatherIcon(data.weathercode).color }} />
        <div>
          <p
            className="text-4xl font-bold"
            style={{ color: 'var(--family-text)', fontFamily: 'Georgia, serif' }}
          >
            {Math.round(data.temperature)}°C
          </p>
          <p className="text-sm font-sans" style={{ color: 'var(--family-text2)' }}>
            {getWeatherDesc(data.weathercode)}
          </p>
        </div>
      </div>

      {/* Detail row: feels-like, rain, wind */}
      <div className="flex flex-wrap gap-x-3 gap-y-1 mb-4">
        {showFeelsLike && (
          <div className="flex items-center gap-1">
            <i
              className="ti ti-temperature"
              style={{ fontSize: 13, color: 'var(--family-text3)' }}
              aria-hidden="true"
            />
            <span className="text-xs font-sans" style={{ color: 'var(--family-text2)' }}>
              Gefühlt{' '}
              <span style={{ fontWeight: 600, color: 'var(--family-text)' }}>
                {Math.round(data.apparentTemperature)}°
              </span>
            </span>
          </div>
        )}
        <div className="flex items-center gap-1">
          <i
            className="ti ti-droplet"
            style={{ fontSize: 13, color: 'var(--family-text3)' }}
            aria-hidden="true"
          />
          <span className="text-xs font-sans" style={{ color: 'var(--family-text2)' }}>
            Regen{' '}
            <span style={{ fontWeight: 600, color: 'var(--family-text)' }}>
              {Math.round(data.precipitationProbability)}%
            </span>
          </span>
        </div>
        <div className="flex items-center gap-1">
          <i
            className="ti ti-wind"
            style={{ fontSize: 13, color: 'var(--family-text3)' }}
            aria-hidden="true"
          />
          <span className="text-xs font-sans" style={{ color: 'var(--family-text2)' }}>
            <span style={{ fontWeight: 600, color: 'var(--family-text)' }}>{data.windspeed}</span> km/h
          </span>
        </div>
      </div>

      {/* Hourly forecast — crosses midnight thanks to forecast_days=2 */}
      {hourlyItems.length > 0 && (
        <div style={{ overflow: 'hidden' }}>
          <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${hourlyItems.length}, 1fr)` }}>
            {hourlyItems.map((h, idx) => (
              <div
                key={idx}
                className="flex flex-col items-center gap-0.5 rounded-lg px-1 py-1.5"
                style={{ background: 'var(--family-surface2)', minWidth: 0 }}
              >
                <span className="text-[10px] font-sans truncate w-full text-center" style={{ color: 'var(--family-text3)' }}>
                  {formatTime(h.time)}
                </span>
                <span className="text-sm font-semibold font-sans" style={{ color: 'var(--family-text)' }}>
                  {Math.round(h.temperature)}°
                </span>
                {h.precipitationProbability > 0 && (
                  <div className="flex items-center gap-0.5">
                    <i
                      className="ti ti-droplet"
                      style={{ fontSize: 10, color: '#378ADD' }}
                      aria-hidden="true"
                    />
                    <span className="text-[10px] font-sans" style={{ color: '#378ADD' }}>
                      {Math.round(h.precipitationProbability)}%
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}