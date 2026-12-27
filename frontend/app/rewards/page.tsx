'use client';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import PageHeader from '@/components/ui/PageHeader';
import { useSSE } from '@/hooks/useSSE';
import { childScanTarget } from '@/hooks/nfcProfileSwitch';
import { useDonetickRefresh } from '@/hooks/useDonetickRefresh';

import { RewardCatalog, type Offer } from '@/components/RewardCatalog';
const base = process.env.NEXT_PUBLIC_API_URL ?? '';

export default function RewardsPage() {
  const router = useRouter();
  const [data, setData] = useState<{ offers: Offer[]; legacy: boolean }>();
  const [error, setError] = useState(false);
  const read = useCallback(async () => {
    try {
      const r = await fetch(base + '/api/donetick/shop/catalog', { cache: 'no-store' });
      if (!r.ok) throw Error();
      const v = await r.json();
      if (v.active === true && Array.isArray(v.catalog)) setData({ offers: v.catalog, legacy: false });
      else if (v.active === false) {
        const response = await fetch(base + '/api/rewards', { cache: 'no-store' });
        if (!response.ok) throw Error();
        const old = await response.json();
        if (!Array.isArray(old)) throw Error();
        setData({ offers: old.map(o => ({ id: o.id, title: o.title, price: o.points_cost, group: 'persoenlich' })), legacy: true });
      } else throw Error();
      setError(false);
    } catch { setData(undefined); setError(true); }
  }, []);
  useEffect(() => { void read(); }, [read]);
  useDonetickRefresh(true, read);
  useSSE({ nfc_scan: event => {
    const child = childScanTarget(event.data);
    if (child) {
      sessionStorage.removeItem('nfc_unlocked_for');
      sessionStorage.setItem('nfc_unlocked_for', child);
      router.push('/user?id=' + encodeURIComponent(child));
    }
  }});
  return <>
    <PageHeader title="Belohnungen"/>
    <div className="px-4 sm:px-6 pb-6">
      <p className="mb-4 text-sm text-family-text2">Schau, was du dir erarbeiten kannst. Zum Einlösen lege deine Figur auf.</p>
      {error ? <p role="alert">Belohnungen gerade nicht erreichbar. <button className="underline" onClick={read}>Erneut versuchen</button></p> : data ? <RewardCatalog offers={data.offers} legacy={data.legacy}/> : <p>Belohnungen werden geladen …</p>}
    </div>
  </>;
}
