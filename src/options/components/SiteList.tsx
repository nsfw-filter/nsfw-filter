import { Button, Input } from 'antd'
import { Trash2 } from 'lucide-react'
import React, { useState } from 'react'

import { normalizeHostEntry } from '../../utils/allowlist'

import { AddRow, ListCard, Row, Host, Remove, EmptyNote, ErrorNote } from './styles'

type Props = {
  sites: string[]
  onChange: (sites: string[]) => void
  // Runs for every valid entry, even one the list already covers.
  onAdd?: (entry: string) => void
  emptyNote: string
}

export const SiteList: React.FC<Props> = ({ sites, onChange, onAdd, emptyNote }) => {
  const [draft, setDraft] = useState('')
  const [invalid, setInvalid] = useState(false)

  const add = (event: React.FormEvent): void => {
    event.preventDefault()
    if (draft.trim() === '') return
    const entry = normalizeHostEntry(draft)
    if (entry === '') {
      setInvalid(true)
      return
    }
    // Exact match only: a subdomain under a broader entry can still matter when
    // the other list has an entry in between.
    if (!sites.includes(entry)) onChange([...sites, entry])
    onAdd?.(entry)
    setDraft('')
  }

  return (
    <>
      <AddRow onSubmit={add}>
        <Input
          placeholder="example.com"
          value={draft}
          status={invalid ? 'error' : undefined}
          aria-invalid={invalid}
          onChange={event => {
            setDraft(event.target.value)
            setInvalid(false)
          }}
        />
        <Button type="primary" htmlType="submit">Add</Button>
      </AddRow>
      {invalid && <ErrorNote role="alert">Enter a domain like example.com. A domain already covers its subdomains, so no wildcards.</ErrorNote>}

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
