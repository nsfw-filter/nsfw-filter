import { Button } from 'antd'
import { ShieldBan } from 'lucide-react'
import React, { useState } from 'react'

import { ALLOW_BLOCKED_SITE } from '../../utils/messages'
import { BlockReason } from '../../utils/siteBlocking'

import { Wrap, Badge, Title, Host, Sub, Actions, Quiet } from './styles'

// The redirect rule puts the blocked URL in the fragment and the matching list
// in the query.
const readBlockedUrl = (): URL | null => {
  try {
    const url = new URL(location.hash.slice(1))
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

const reason = (): BlockReason =>
  new URLSearchParams(location.search).get('reason') === 'custom' ? 'custom' : 'list'

const goBack = (): void => {
  if (history.length > 1) {
    history.back()
    return
  }
  // A blocked page opened in a fresh tab has nowhere to go back to.
  chrome.tabs.getCurrent()
    .then(tab => { if (tab?.id !== undefined) return chrome.tabs.update(tab.id, { url: 'chrome://newtab/' }) })
    .catch(() => undefined)
}

export const BlockPage: React.FC = () => {
  const blocked = readBlockedUrl()
  const custom = reason() === 'custom'
  const [allowing, setAllowing] = useState(false)
  const [failed, setFailed] = useState(false)

  const allow = (): void => {
    if (blocked === null) return
    setAllowing(true)
    chrome.runtime.sendMessage({ type: ALLOW_BLOCKED_SITE, host: blocked.hostname, reason: reason() })
      .then((ok: boolean) => {
        if (ok) location.replace(blocked.href)
        else throw new Error('not allowed')
      })
      .catch(() => {
        setAllowing(false)
        setFailed(true)
      })
  }

  return (
    <Wrap>
      <Badge><ShieldBan size={32} /></Badge>
      <Title>This site is blocked</Title>
      {blocked !== null && <Host>{blocked.hostname}</Host>}
      <Sub>
        {custom
          ? 'You added this site to your blocked sites in NSFW Filter.'
          : 'NSFW Filter blocks sites on its list of adult websites.'}
      </Sub>
      <Actions>
        <Button type="primary" size="large" onClick={goBack}>Go back</Button>
        {blocked !== null && (
          <Quiet onClick={allow} disabled={allowing}>
            {failed
              ? 'Could not allow this site. Try again.'
              : custom ? 'Unblock this site' : 'Not an adult site? Allow it'}
          </Quiet>
        )}
      </Actions>
    </Wrap>
  )
}
