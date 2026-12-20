import { Button, Input } from 'antd'
import { Trash2 } from 'lucide-react'
import React, { useState } from 'react'

import { isHostAllowed, normalizeHostEntry } from '../../utils/allowlist'

import { AddRow, ListCard, Row, Host, Remove, EmptyNote } from './styles'

type Props = {
  sites: string[]
  onChange: (sites: string[]) => void
  emptyNote: string
}

export const SiteList: React.FC<Props> = ({ sites, onChange, emptyNote }) => {
  const [draft, setDraft] = useState('')

  const add = (event: React.FormEvent): void => {
    event.preventDefault()
    const entry = normalizeHostEntry(draft)
    if (entry === '') return
    // isHostAllowed, not includes: a broader entry already covers a subdomain.
    if (!isHostAllowed(entry, sites)) onChange([...sites, entry])
    setDraft('')
  }

  return (
    <>
      <AddRow onSubmit={add}>
        <Input
          placeholder="example.com"
          value={draft}
          onChange={event => setDraft(event.target.value)}
        />
        <Button type="primary" htmlType="submit">Add</Button>
      </AddRow>

      <ListCard>
        {sites.length === 0
          ? <EmptyNote>{emptyNote}</EmptyNote>
          : sites.map(entry => (
            <Row key={entry}>
              <Host>{entry}</Host>
              <Remove onClick={() => onChange(sites.filter(site => site !== entry))} aria-label={`Remove ${entry}`}>
                <Trash2 size={16} />
              </Remove>
            </Row>
          ))}
      </ListCard>
    </>
  )
}
