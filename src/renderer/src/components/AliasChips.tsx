// 별칭 칩 편집: 칩마다 지우기 버튼, 끝에 "별칭" 추가 버튼(누르면 입력칸). 명부의 별칭 칸과 관리자 별칭 프리셋에서 쓴다.

import { useState } from 'react'
import { Plus, X } from 'lucide-react'

export function AliasChips({
  id,
  name,
  aliases,
  muted = false,
  disabled = false,
  onSave,
}: {
  /** 입력칸 id에 쓰는 고유 값 */
  id: string
  /** 학생 이름 (버튼·입력칸 이름) */
  name: string
  aliases: string[]
  /** 흐리게(관리자 기본 별칭을 따르는 중) */
  muted?: boolean
  /** 바깥에서 같은 목록을 저장하는 중(붙여넣기 등)이면 잠근다 */
  disabled?: boolean
  onSave: (aliases: string[]) => Promise<void>
}) {
  const [adding, setAdding] = useState(false)
  const [value, setValue] = useState('')
  // 저장(과 목록 다시 읽기)이 끝날 때까지 잠근다: 끝나기 전에 또 고치면 옛 목록을 기준으로 저장해 지운 별칭이 되살아난다
  const [ownSaving, setSaving] = useState(false)
  const saving = ownSaving || disabled
  const save = async (next: string[]) => {
    if (saving) return
    setSaving(true)
    try {
      await onSave(next)
    } finally {
      setSaving(false)
    }
  }
  const add = async () => {
    const v = value.trim()
    setValue('')
    setAdding(false)
    if (v) await save([...aliases, v])
  }
  return (
    <>
      {aliases.map((a) => (
        <span key={a} className={`alias-chip ${muted ? 'preset' : ''}`}>
          {a}
          <button
            type="button"
            className="alias-remove"
            aria-label={`별칭 ${a} 지우기`}
            disabled={saving}
            onClick={() => void save(aliases.filter((x) => x !== a))}
          >
            <X size={12} aria-hidden />
          </button>
        </span>
      ))}
      {adding ? (
        <>
          <label className="visually-hidden" htmlFor={`alias-${id}`}>
            {name} 새 별칭
          </label>
          <input
            id={`alias-${id}`}
            className="input alias-input"
            value={value}
            autoFocus
            maxLength={30}
            onChange={(e) => setValue(e.target.value)}
            onBlur={() => void add()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void add()
              if (e.key === 'Escape') {
                setValue('')
                setAdding(false)
              }
            }}
          />
        </>
      ) : (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdding(true)} aria-label={`${name} 별칭 추가`} disabled={saving}>
          <Plus size={12} aria-hidden />
          별칭
        </button>
      )}
    </>
  )
}
