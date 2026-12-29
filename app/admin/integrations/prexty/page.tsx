'use client'

import { authFetch } from '@/lib/auth-fetch'
import { useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { confirmDialog } from '@/components/ConfirmDialog'
import { useIntegrations } from '@/components/integrations/IntegrationsShell'
import { IntegrationPage, IntegrationHeader, Card, Notice, Icon, btn, inputCls, inputStyle } from '@/components/integrations/ui'

const DEFAULT_BASE = 'https://prexty.com'

export default function PrextyIntegration() {
  const [companyId, setCompanyId] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE)
  const [showKey, setShowKey] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)

  const [integration, setIntegration] = useState<any>(null)
  const [copied, setCopied] = useState(false)
  const [linkBusy, setLinkBusy] = useState(false)
  const [testTarget, setTestTarget] = useState('')
  const [testBusy, setTestBusy] = useState(false)
  const [testMsg, setTestMsg] = useState('')
  const [testOk, setTestOk] = useState(false)

  // Shops: which Colvy location each Prexty outlet's in-store sales go to.
  const [shopOutlets, setShopOutlets] = useState<{ key: string; name: string; sales: number; locationId: string | null; pinned: boolean; suggested: string | null }[]>([])
  const [shopLocations, setShopLocations] = useState<{ id: string; label?: string | null; suburb?: string | null }[]>([])
  const [shopDraft, setShopDraft] = useState<Record<string, string>>({})
  const [shopBusy, setShopBusy] = useState(false)
  const [shopMsg, setShopMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // Waiting customers linked to the old store's products → Prexty's (lib/prexty-relink).
  const [relinkBusy, setRelinkBusy] = useState(false)
  const [relinkMsg, setRelinkMsg] = useState<{ ok: boolean; text: string; unmatched?: string[] } | null>(null)
  const relinkWaitlists = async () => {
    setRelinkBusy(true); setRelinkMsg(null)
    try {
      const res = await authFetch('/api/prexty/relink-waitlist', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ companyId }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok || !d.ok) { setRelinkMsg({ ok: false, text: d.error || 'Couldn’t link them. Try again.' }); return }
      const left = d.remaining ? ` ${d.remaining} more to go: press it again.` : ''
      const none = !d.linked && !d.unmatched?.length
      setRelinkMsg({
        ok: true,
        text: none ? 'Everyone waiting is already linked to a Prexty product.' : `Linked ${d.linked} waiting customer${d.linked === 1 ? '' : 's'} to Prexty products.${d.unmatched?.length ? ` ${d.unmatched.length} couldn’t be matched: press Notify now on the Waitlists page when those arrive.` : ''}${left}`,
        unmatched: (d.unmatched || []).map((u: any) => u.item).filter(Boolean),
      })
    } catch { setRelinkMsg({ ok: false, text: 'Couldn’t link them. Try again.' }) } finally { setRelinkBusy(false) }
  }
  const loadShops = async (cid: string) => {
    try {
      const d = await (await authFetch(`/api/prexty/outlets?companyId=${cid}`)).json()
      setShopOutlets(d.outlets || []); setShopLocations(d.locations || [])
      setShopDraft(Object.fromEntries((d.outlets || []).map((o: any) => [o.key, o.locationId || ''])))
    } catch {}
  }
  useEffect(() => { if (companyId && integration && !integration.texting_only) loadShops(companyId) }, [companyId, integration?.id, integration?.texting_only])
  const shopsChanged = shopOutlets.some(o => (shopDraft[o.key] || '') !== (o.locationId || '') || (!o.pinned && shopDraft[o.key] !== undefined && o.locationId === null && shopDraft[o.key] !== ''))
  const saveShops = async () => {
    setShopBusy(true); setShopMsg(null)
    try {
      const res = await authFetch('/api/prexty/outlets', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, map: shopDraft }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Could not save')
      setShopMsg({ ok: true, text: d.conversations ? `Saved. ${d.conversations} earlier conversation${d.conversations === 1 ? '' : 's'} filed under ${d.conversations === 1 ? 'its' : 'their'} shop.` : 'Saved.' })
      await loadShops(companyId)
    } catch (e: any) { setShopMsg({ ok: false, text: e.message || 'Could not save' }) }
    finally { setShopBusy(false) }
  }

  const webhookUrl = integration?.webhook_token && typeof window !== 'undefined'
    ? `${window.location.origin}/api/webhooks/prexty?t=${integration.webhook_token}`
    : ''
  // Texting only (no Prexty API key): Prexty's own support workspace, which texts sign-up codes.
  // Nothing calls Prexty, so the store cards (shops, waitlists, test order) stay hidden.
  const textingOnly = !!integration?.texting_only

  const { companyId: shellCompanyId, ready: shellReady, setActive } = useIntegrations()
  useEffect(() => {
    if (!shellReady) return
    const init = async () => {
      try {
        const cid = shellCompanyId
        if (cid) {
          setCompanyId(cid)
          const res = await authFetch(`/api/prexty/setup?companyId=${cid}`)
          const d = await res.json()
          if (d.data) {
            setIntegration(d.data)
            if (d.data.base_url) setBaseUrl(d.data.base_url)
          }
        }
      } catch {}
      setLoading(false)
    }
    init()
  }, [shellReady, shellCompanyId])

  const save = async () => {
    setError(''); setSuccess('')
    if (!companyId) { setError('Could not resolve your company.'); return }
    if (!integration && !apiKey.trim()) { setError('Enter your Prexty API key.'); return }
    setSaving(true)
    try {
      const res = await authFetch('/api/prexty/setup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId,
          apiKey: apiKey.trim() || undefined,
          baseUrl: (baseUrl || DEFAULT_BASE).trim(),
          isUpdate: !!integration,
        }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Failed to connect')
      setIntegration(d.data)
      setApiKey('')
      setActive('prexty', true)
      setSuccess('Prexty connected. The API key works.')
    } catch (e: any) {
      setError(e.message || 'Failed to connect')
    } finally {
      setSaving(false)
    }
  }

  const createTextingLink = async () => {
    setError(''); setSuccess('')
    if (!companyId) { setError('Could not resolve your company.'); return }
    setLinkBusy(true)
    try {
      const res = await authFetch('/api/prexty/setup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, textingOnly: true }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Could not create the texting link')
      setIntegration(d.data)
      setActive('prexty', true)
      setSuccess(d.created ? 'Texting link created. Copy it into Prexty admin.' : 'This workspace already has a link. It works for texting too.')
    } catch (e: any) {
      setError(e.message || 'Could not create the texting link')
    } finally {
      setLinkBusy(false)
    }
  }

  const sendTestOrder = async () => {
    if (!webhookUrl) return
    setTestBusy(true); setTestMsg('')
    try {
      const target = testTarget.trim()
      const isEmail = target.includes('@')
      const stamp = Date.now()
      const payload = {
        event: 'order.created',
        id: stamp,
        order_number: `TEST-${String(stamp).slice(-5)}`,
        status: 'completed',
        total: 12.34,
        currency: 'AUD',
        outlet_name: 'Test Outlet',
        customer: {
          name: 'Prexty Test Customer',
          email: isEmail ? target : 'test+prexty@example.com',
          mobile: isEmail ? '' : target,
        },
        items: [{ name: 'Test item', qty: 1, price: 12.34 }],
        created_at: new Date().toISOString(),
      }
      const res = await fetch(webhookUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok || d.ok === false) throw new Error(d.reason || d.error || 'Test failed')
      setTestOk(true); setTestMsg(`Sent test order #${payload.order_number}. Open the inbox to see it arrive.`)
    } catch (e: any) {
      setTestOk(false); setTestMsg(e.message || 'Test failed')
    } finally { setTestBusy(false) }
  }

  const disconnect = async () => {
    if (!companyId || !await confirmDialog('Disconnect Prexty from this company?')) return
    setSaving(true); setError(''); setSuccess('')
    try {
      const res = await authFetch(`/api/prexty/setup?companyId=${companyId}`, { method: 'DELETE' })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error || 'Failed to disconnect')
      setIntegration(null); setApiKey(''); setBaseUrl(DEFAULT_BASE); setActive('prexty', false)
      setSuccess('Prexty disconnected.')
    } catch (e: any) {
      setError(e.message || 'Failed to disconnect')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <IntegrationPage>
        <IntegrationHeader id="prexty" />
        <div className="bg-white rounded-2xl border p-6 text-sm" style={{ borderColor: 'var(--border)', color: 'var(--slate)' }}>Loading…</div>
      </IntegrationPage>
    )
  }

  return (
    <IntegrationPage>
      <IntegrationHeader id="prexty" connected={!!integration?.is_active}
        desc="Pull customers and order history from your Prexty point of sale into the chat." />

      {error && <Notice tone="error">{error}</Notice>}
      {success && <Notice tone="success">{success}</Notice>}

      <div className="grid gap-5 lg:grid-cols-2 items-start">
        <div className="space-y-5">
          <Card icon="key" title="External API key"
            sub={<>Create a key in Prexty under <strong style={{ color: 'var(--ink)' }}>External API</strong> and paste it here. Colvy sends it in the <code>X-Prexty</code> header, and it gives access to this business&rsquo;s data.</>}>
            {integration && (
              <div className="flex items-center gap-2 mb-4 p-3 rounded-xl text-sm" style={{ background: 'var(--canvas, #f8f8fa)', color: 'var(--slate)' }}>
                <span style={{ color: '#16a34a' }}><Icon name="check" size={15} /></span>
                <span>{textingOnly
                  ? <>Texting only. No Prexty business is linked. Paste a business key here only if this workspace should also get that store&rsquo;s orders and customers.</>
                  : <>Connected to <strong style={{ color: 'var(--ink)' }}>{integration.store_name || integration.base_url}</strong>. Paste a new key to replace it.</>}</span>
              </div>
            )}
            <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--ink)' }}>API key</label>
            <div className="flex gap-2 mb-3">
              <input type={showKey ? 'text' : 'password'} value={apiKey} onChange={e => setApiKey(e.target.value)}
                placeholder={integration ? '•••••••• (unchanged)' : 'Paste your Prexty API key'} className={inputCls + ' flex-1'} style={inputStyle} />
              <button type="button" onClick={() => setShowKey(v => !v)} {...btn('secondary')} aria-label={showKey ? 'Hide key' : 'Show key'}>
                <Icon name={showKey ? 'eyeOff' : 'eye'} size={15} />
              </button>
            </div>
            <button type="button" onClick={() => setShowAdvanced(v => !v)} className="inline-flex items-center gap-1 text-xs font-semibold cursor-pointer" style={{ color: 'var(--slate)', background: 'none', border: 'none', padding: 0 }}>
              <Icon name={showAdvanced ? 'chevronDown' : 'chevron'} size={13} /> Advanced
            </button>
            {showAdvanced && (
              <div className="mt-3">
                <label className="block text-sm font-medium mb-1.5" style={{ color: 'var(--ink)' }}>API base URL</label>
                <input type="text" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder={DEFAULT_BASE} className={inputCls} style={inputStyle} />
                <p className="text-xs mt-1" style={{ color: 'var(--slate)' }}>Only change this if your Prexty runs on a different address. Default: {DEFAULT_BASE}.</p>
              </div>
            )}
            <div className="flex gap-2 mt-5 pt-5 border-t flex-wrap" style={{ borderColor: 'var(--border)' }}>
              <button onClick={save} disabled={saving} {...btn('primary', 'md', 'flex-1')}>
                {saving ? 'Testing…' : integration && !textingOnly ? 'Test & save' : 'Connect Prexty'}
              </button>
              {integration && (
                <button onClick={disconnect} disabled={saving} {...btn('danger')}><Icon name="unlink" size={14} /> Disconnect</button>
              )}
            </div>
          </Card>

          {!integration && (
            <Card icon="chat" title="Texting only (Prexty admin)"
              sub={<>For Prexty&rsquo;s own support workspace. Prexty texts new businesses their sign-up code from this workspace&rsquo;s number. No business key is needed and no store data is linked.</>}>
              <button type="button" onClick={createTextingLink} disabled={linkBusy} {...btn('primary')}>
                <Icon name="plus" size={14} /> {linkBusy ? 'Creating…' : 'Create texting link'}
              </button>
              <p className="text-xs mt-2.5" style={{ color: 'var(--slate)', margin: '10px 0 0' }}>
                Then paste the link in Prexty admin under Integrated apps, then Colvy, then <strong style={{ color: 'var(--ink)' }}>Texting link</strong>.
              </p>
            </Card>
          )}

          <Card icon="info" title="How it works">
            <ul className="space-y-2.5 text-sm" style={{ color: 'var(--slate)', margin: 0, padding: 0, listStyle: 'none' }}>
              {[
                'Colvy checks the key against Prexty’s live customers API.',
                'Each customer’s spend and order history show in their chat.',
                'When a customer is added in Prexty, or their name, email, mobile, company or address is changed there, their contact here is updated too. The customer isn’t messaged.',
                'Add the order webhook to Prexty and new orders land in the right conversation, matched by email or phone, with the outlet shown.',
                'Paste the same webhook address into Prexty (Integrated Apps, then Colvy) and the register gets a Text receipt button: the customer is texted a link to their receipt from your business number.',
                'With it in Prexty, orders from your Prexty online store come in like WooCommerce or Shopify orders: in the customer’s conversation and on Orders, with an alert, and Order Automation texts them as the order is paid, dispatched or collected.',
                'Sales rung up on the register come in too, as WooCommerce’s in-store copies did: on Orders as In store, and for a customer with an email or mobile in their conversation with an In-store sale alert. Nothing is sent to the customer.',
                'With it in Prexty, shoppers who leave your Prexty online store at checkout show up as abandoned carts. Turn on “Message shoppers who leave checkout” in Order Automation and each gets one reminder.',
                'Shoppers can ask to be told when a sold-out product is back. They show on Waitlists, and are texted when Prexty has it in stock again.',
              ].map((t, i) => (
                <li key={i} className="flex gap-2.5"><span className="mt-0.5" style={{ color: 'var(--coral)' }}><Icon name="check" size={15} /></span><span>{t}</span></li>
              ))}
            </ul>
          </Card>
        </div>

        <div className="space-y-5">
        {integration && webhookUrl ? (
          <Card icon="webhook" title={textingOnly ? 'Texting link' : 'Order webhook URL'}
            sub={textingOnly
              ? <>Paste this in Prexty admin under Integrated apps, then Colvy, then <strong style={{ color: 'var(--ink)' }}>Texting link</strong>. Prexty then texts sign-up codes from this workspace&rsquo;s number.</>
              : <>Give this to Prexty (or your developer). Prexty should <strong style={{ color: 'var(--ink)' }}>POST</strong> each <code>order.*</code> and <code>customer.*</code> event here, and Colvy matches them by email or phone, just like WooCommerce.</>}>
            <div className="flex gap-2">
              <input readOnly value={webhookUrl} onFocus={e => e.currentTarget.select()} className={inputCls + ' flex-1 font-mono'} style={{ ...inputStyle, fontSize: 12.5, background: 'var(--canvas, #f8f8fa)' }} />
              <button type="button" onClick={() => { navigator.clipboard?.writeText(webhookUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }) }} {...btn('secondary')}>
                <Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="flex items-start gap-1.5 text-xs mt-2" style={{ color: 'var(--slate)' }}>
              <span className="mt-px"><Icon name="lock" size={12} /></span>
              <span>This address contains a secret token, so treat it like a password.{textingOnly ? '' : <> Prexty can also send the <code>X-Prexty</code> key on each call instead.</>}</span>
            </p>

            {!textingOnly && <div className="mt-5 pt-5 border-t" style={{ borderColor: 'var(--border)' }}>
              <label className="block text-sm font-semibold mb-1" style={{ color: 'var(--ink)' }}>Send a test order</label>
              <p className="text-xs mb-2.5" style={{ color: 'var(--slate)' }}>Posts a sample order to the webhook so you can watch it arrive. Enter a real customer&rsquo;s email or phone to add it to their chat, or leave it blank for a test conversation.</p>
              <div className="flex gap-2 flex-wrap sm:flex-nowrap">
                <input value={testTarget} onChange={e => setTestTarget(e.target.value)} placeholder="Customer email or phone (optional)" className={inputCls + ' flex-1 min-w-0'} style={inputStyle} />
                <button type="button" onClick={sendTestOrder} disabled={testBusy} {...btn('primary', 'md', 'whitespace-nowrap')}>
                  <Icon name="send" size={14} /> {testBusy ? 'Sending…' : 'Send test order'}
                </button>
              </div>
              {testMsg && <p className="text-xs mt-2" style={{ color: testOk ? '#15803d' : '#b42318' }}>{testMsg}</p>}
            </div>}
          </Card>
        ) : (
          <Card icon="webhook" title="Order webhook URL">
            <p className="text-sm" style={{ color: 'var(--slate)', margin: 0 }}>Connect Prexty first, or create a texting link. Then this shows the address to give Prexty.</p>
          </Card>
        )}

        {integration && !textingOnly && (
          <Card icon="store" title="Shops"
            sub={<>Choose which Colvy location each Prexty outlet belongs to. In-store sales then show under that shop in the inbox, and the chat names the shop and receipt number.</>}>
            {shopLocations.length < 2 && (
              <p className="text-sm mb-3" style={{ color: 'var(--slate)', margin: '0 0 12px' }}>
                {shopLocations.length ? 'You have one location, so every sale goes there. ' : 'Add your shops under Locations first. '}
                <a href="/admin/locations" style={{ color: 'var(--coral)', fontWeight: 600 }}>Manage locations</a>
              </p>
            )}
            {shopOutlets.length === 0 ? (
              <p className="text-sm" style={{ color: 'var(--slate)', margin: 0 }}>No in-store sales yet. Outlets appear here after Prexty sends its first sale; names that match a location (like &ldquo;Oakleigh&rdquo;) are filed automatically.</p>
            ) : (
              <div className="space-y-2">
                {shopOutlets.map(o => (
                  <div key={o.key} className="flex items-center gap-3 p-3 rounded-xl" style={{ background: 'var(--canvas, #f8f8fa)' }}>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold truncate" style={{ color: 'var(--ink)', margin: 0 }}>{o.name}</p>
                      <p className="text-xs" style={{ color: 'var(--slate)', margin: 0 }}>
                        {o.sales} sale{o.sales === 1 ? '' : 's'}
                        {!o.pinned && o.suggested ? ' · matched by name' : !o.pinned && !o.locationId ? ' · not matched yet' : ''}
                      </p>
                    </div>
                    <select value={shopDraft[o.key] ?? ''} onChange={e => setShopDraft(d => ({ ...d, [o.key]: e.target.value }))}
                      className={inputCls} style={{ ...inputStyle, width: 230, maxWidth: '55%', fontSize: 13, padding: '8px 26px 8px 10px', flexShrink: 0 }} aria-label={`Location for ${o.name}`}>
                      <option value="">No location</option>
                      {shopLocations.map(l => <option key={l.id} value={l.id}>{l.label || l.suburb || 'Location'}</option>)}
                    </select>
                  </div>
                ))}
                <div className="flex items-center gap-3 pt-3 flex-wrap">
                  <button type="button" onClick={saveShops} disabled={shopBusy} {...btn('primary')}>{shopBusy ? 'Saving…' : 'Save shops'}</button>
                  {shopMsg && <span className="text-xs" style={{ color: shopMsg.ok ? '#15803d' : '#b42318' }}>{shopMsg.text}</span>}
                  {!shopMsg && shopsChanged && <span className="text-xs" style={{ color: 'var(--slate)' }}>Unsaved changes</span>}
                </div>
                <p className="text-xs" style={{ color: 'var(--slate)', margin: '8px 0 0' }}>
                  Saving also files earlier in-store sales under their shop. Conversations you&rsquo;ve already placed in a location stay where they are.
                  {' '}Texts to a shop&rsquo;s customers go out from that shop&rsquo;s own number once it has one; until then they use your main number.
                </p>
              </div>
            )}
          </Card>
        )}

        {integration && !textingOnly && (
          <Card icon="bell" title="Waitlists"
            sub={<>Colvy now finds products, stock and pictures in Prexty. Customers who joined a waitlist for a product of your old store (WooCommerce) are linked to that product in Prexty here, so they get their text automatically when Prexty restocks it.</>}>
            <div className="flex items-center gap-3 flex-wrap">
              <button type="button" onClick={relinkWaitlists} disabled={relinkBusy} {...btn('primary')}>{relinkBusy ? 'Linking…' : 'Link waitlists to Prexty'}</button>
              {relinkMsg && <span className="text-xs" style={{ color: relinkMsg.ok ? '#15803d' : '#b42318' }}>{relinkMsg.text}</span>}
            </div>
            {relinkMsg?.unmatched?.length ? (
              <p className="text-xs" style={{ color: 'var(--slate)', margin: '10px 0 0' }}>Not matched: {Array.from(new Set(relinkMsg.unmatched)).slice(0, 12).join(', ')}{relinkMsg.unmatched.length > 12 ? '…' : ''}</p>
            ) : null}
            <p className="text-xs" style={{ color: 'var(--slate)', margin: '10px 0 0' }}>Matched by the product&rsquo;s SKU, or by its exact name. Nobody is messaged.</p>
          </Card>
        )}
        </div>
      </div>
    </IntegrationPage>
  )
}
