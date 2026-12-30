// 공유 통계: 시즌마다 동의한 사람들의 기록을 합친 조합별 승률. 누구나(로그인 없이, 데스크톱 앱에서도) 본다.
// 집계는 서버가 바뀐 시즌만 하루 읽기 예산 안에서 다시 한다 (worker/stats.ts). 여기서는 받아서 보여 주기만 한다.
// 넓은 창에서는 공격·방어 조합을 나란히, 좁으면(1400px 미만) 공격/방어 토글로 한쪽만 보여 준다.
// 휴대폰은 SharedPhone (순위 A / 메타 요약 C, 학생 순위와 "이 시즌 통계 공유" 스위치도 이 화면에).

import { useMemo } from 'react'
import { FileSpreadsheet, Globe, RefreshCw, Search, Shield, Swords, TriangleAlert } from 'lucide-react'
import { parseCompositionKey } from '../../../shared/stats'
import { SHARED_SCOPE, useSharedStats } from '../lib/sharedStats'
import { normalizeName } from '../../../shared/fuzzy'
import { useApp } from '../lib/store'
import { exportSharedCompositions } from '../lib/exportTables'
import { pct, shortDateTime, weighted } from '../lib/format'
import { EmptyState, InfoTip, OwnerOnlyBadge, Pager, ScopeBadge, Segmented, type SortDir, SortHeader, Spinner, TeamStrip } from '../components/ui'
import { usePageState } from '../lib/pageState'
import { TABLE_PAGE, usePagination } from '../lib/pagination'
import { ContributorsButton } from '../components/Contributors'
import { usePhone } from '../lib/phone'
import { SharedStatsPhone } from './SharedPhone'
import { DutyEmptyState } from '../components/Duty'

type SortKey = 'rate' | 'games' | 'people'
type Role = 'attack' | 'defense'
const ROLES: Role[] = ['attack', 'defense']
const ROLE_LABEL: Record<Role, string> = { attack: '공격', defense: '방어' }

export function SharedStatsPage() {
  const { activeSeason, studentsByKey, roster, rosterSync, syncRoster, cloud } = useApp()
  // 화면을 오가도 기억한다 (lib/pageState.ts)
  const [role, setRole] = usePageState<Role>('shared:role', 'attack')
  const [query, setQuery] = usePageState('shared:query', '')
  const [sortKey, setSortKey] = usePageState<SortKey>('shared:sort', 'games')
  const [dir, setDir] = usePageState<SortDir>('shared:dir', 'desc')
  const seasonId = activeSeason?.kind === 'official' && !activeSeason.unknown ? activeSeason.id : null
  const { data, error, loading, reload } = useSharedStats(seasonId)

  // 두 역할을 함께 거르고 정렬한다 (넓은 창은 나란히, 좁은 창은 고른 쪽만)
  const rows = useMemo(() => {
    if (!data) return []
    const q = normalizeName(query.trim())
    return data.stats.compositions
      .map((c) => ({ ...c, ...parseCompositionKey(c.team) }))
      .filter(
        (c) =>
          !q ||
          [...c.strikers, ...c.specials].some((k) => {
            const s = studentsByKey.get(k)
            return s && [s.name, ...s.aliases].some((n) => normalizeName(n).includes(q))
          }),
      )
      .sort((a, b) => {
        const cmp = a[sortKey] - b[sortKey] || b.games - a.games
        return (dir === 'asc' ? cmp : -cmp) || a.team.localeCompare(b.team)
      })
  }, [data, seasonId, query, sortKey, dir, studentsByKey])
  const rowsOf = (r: Role) => rows.filter((c) => c.role === r)
  // 역할마다 따로 나눠 본다 (받은 결과 안에서): 조건·정렬이 바뀌면 1쪽. 받는 중에는 쪽을 당기지 않는다(lib/pagination.ts는 기억만 하고 고치지 않는다)
  const resetKey = `${query}|${sortKey}|${dir}`
  const paged: Record<Role, ReturnType<typeof usePagination<(typeof rows)[number]>>> = {
    attack: usePagination(rowsOf('attack'), TABLE_PAGE, resetKey, `shared:${seasonId ?? ''}:attack-page`, !!data),
    defense: usePagination(rowsOf('defense'), TABLE_PAGE, resetKey, `shared:${seasonId ?? ''}:defense-page`, !!data),
  }

  const onSort = (k: SortKey) => {
    if (k === sortKey) setDir(dir === 'asc' ? 'desc' : 'asc')
    else {
      setSortKey(k)
      setDir('desc')
    }
  }
  const phone = usePhone()
  if (phone) {
    return (
      <div className="page">
        <h1 className="visually-hidden">공유 통계</h1>
        <SharedStatsPhone seasonId={seasonId} data={data} loading={loading} error={error} reload={() => void reload()} />
      </div>
    )
  }

  const howToShare = window.api.cloud
    ? cloud?.user
      ? '조합 통계 화면에서 "이 시즌 통계 공유"를 켜면 내 기록도 보탤 수 있어요.'
      : '설정에서 Discord로 로그인한 뒤, 조합 통계 화면에서 "이 시즌 통계 공유"를 켜면 내 기록도 보탤 수 있어요.'
    : '웹 버전에서 Discord로 로그인하면 내 기록도 보탤 수 있어요.'

  if (!seasonId) {
    return (
      <EmptyState icon={<Globe size={40} />} title="공식 시즌을 골라 주세요">
        공유 통계는 공식 시즌마다 모아요. 위의 시즌 탭에서 공식 시즌을 고르세요.
      </EmptyState>
    )
  }
  const current = data

  return (
    <div className="page fill">
      <h1 className="visually-hidden">공유 통계</h1>
      <div className="toolbar">
        {current?.status === 'ready' && (
          <>
            {/* 좁은 창에서만 보인다 (넓으면 두 역할이 나란히) */}
            <div className="role-toggle">
              <Segmented
                label="역할"
                value={role}
                options={[
                  { value: 'attack', label: '공격 조합', icon: <Swords size={14} aria-hidden /> },
                  { value: 'defense', label: '방어 조합', icon: <Shield size={14} aria-hidden /> },
                ]}
                onChange={setRole}
              />
            </div>
            <div className="field toolbar-search">
              <label htmlFor="shared-search" className="visually-hidden">
                학생으로 찾기
              </label>
              <div className="input-with-icon">
                <Search size={16} aria-hidden />
                <input id="shared-search" className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="학생으로 찾기 · 이름 또는 별칭" />
              </div>
            </div>
            <ScopeBadge text="여러 사람 · 양쪽 편성" detail={SHARED_SCOPE} />
          </>
        )}
        <div className="toolbar-actions">
          {current?.status === 'ready' && (
            <span className="status-note">
              {current.stats.ownerOnly && current.stats.battles !== null ? (
                <>
                  운영자 기록만 · 전투 <span className="num">{current.stats.battles}</span>건
                </>
              ) : current.stats.people === null ? (
                <>공유한 사람 {current.rules.minPeople}명 미만</>
              ) : (
                <>
                  <span className="num">{current.stats.people}</span>명 · 전투 <span className="num">{current.stats.battles}</span>건
                </>
              )}
              {current.builtAt && <> · {shortDateTime(current.builtAt)} 집계</>}
              {current.frozen && ' · 고정'}
            </span>
          )}
          {current?.status === 'ready' && (
            <InfoTip label="공유 통계 기준">
              서로 다른 {current.rules.minPeople}명 이상이 기록한 조합을 보여요. 그보다 적은 조합은 운영자 기록만으로 보여 주고 &quot;운영자 기록&quot;으로 표시해요. 한 사람의 같은 조합은 기본{' '}
              {current.rules.perTeamCap}판까지 반영해요(관리자가 사람마다 다르게 정할 수 있어요).
              {current.frozen ? ' 시즌이 끝나 통계를 고정했어요.' : current.stale ? ' 새 기록은 다음 집계 때 반영돼요.' : ''}
            </InfoTip>
          )}
          {current?.status === 'ready' && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!rows.length}
              aria-label="CSV로 내보내기"
              onClick={() => exportSharedCompositions(rows, studentsByKey, activeSeason?.name ?? '시즌', current.builtAt)}
            >
              <FileSpreadsheet size={14} aria-hidden />
              <span>
              CSV<span className="label-long">로 내보내기</span>
            </span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label="공유 통계 새로고침"
            title="공유 통계 새로고침"
            disabled={loading}
            onClick={() => void reload()}
          >
            {loading ? <Spinner /> : <RefreshCw size={16} aria-hidden />}
          </button>
        </div>
      </div>

      {error && (
        <p className="notice warn" role="alert">
          <TriangleAlert size={14} aria-hidden />
          {error}
        </p>
      )}
      {!roster.students.length && (
        <div className="notice notice-action" role="status">
          <TriangleAlert size={14} aria-hidden />
          <span>학생 명부를 동기화하면 조합에 학생 아이콘이 보여요.</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void syncRoster()} disabled={rosterSync.running}>
            {rosterSync.running ? <Spinner /> : <RefreshCw size={14} aria-hidden />}
            학생 명부 동기화
          </button>
        </div>
      )}

      {!current ? (
        loading ? (
          <Spinner label="공유 통계를 받는 중" />
        ) : null
      ) : current.status === 'none' ? (
        <DutyEmptyState icon={<Globe size={40} />} title="아직 이 시즌 기록을 공유한 사람이 없어요">
          {howToShare}
        </DutyEmptyState>
      ) : current.status === 'pending' ? (
        <EmptyState icon={<Globe size={40} />} title={current.recomputing ? '통계를 다시 계산하고 있어요' : '첫 집계를 기다리고 있어요'}>
          {current.recomputing ? '공유 설정이나 기록이 바뀌어 다시 계산하는 동안 결과를 가려 두었어요.' : '공유한 기록을 모아 계산하고 있어요.'} 잠시 뒤에 새로고침해 주세요.
        </EmptyState>
      ) : (
        <>
          {!rows.length ? (
            <DutyEmptyState icon={<Globe size={40} />} title="보여 줄 조합이 없어요">
              {query ? '찾는 학생이 들어간 조합이 없어요.' : `아직 ${current.rules.minPeople}명 이상이 함께 기록한 조합이 없어요.`}
            </DutyEmptyState>
          ) : (
            <div className="role-board" data-role={role}>
              {ROLES.map((r) => {
                const list = rowsOf(r)
                const page = paged[r]
                return (
                  <section key={r} className="role-col" data-col={r} aria-label={`${ROLE_LABEL[r]} 조합`}>
                    {list.length ? (
                      <div className="table-wrap">
                        <table className="data" id={`shared-${r}-table`}>
                          <thead>
                            <tr>
                              <th>
                                <span className={`badge badge-${r}`}>
                                  {r === 'attack' ? <Swords size={12} aria-hidden /> : <Shield size={12} aria-hidden />}
                                  {ROLE_LABEL[r]}
                                </span>{' '}
                                조합 <span className="num th-count">{list.length}</span>
                              </th>
                              <SortHeader label="승률" sortKey="rate" current={sortKey} dir={dir} onSort={onSort} />
                              <SortHeader label="판수" sortKey="games" current={sortKey} dir={dir} onSort={onSort} right />
                              <SortHeader label="기록한 사람" sortKey="people" current={sortKey} dir={dir} onSort={onSort} right />
                            </tr>
                          </thead>
                          <tbody>
                            {page.rows.map((c) => (
                              <tr key={`${c.role}:${c.team}`}>
                                <td>
                                  <TeamStrip strikers={c.strikers} specials={c.specials} size={32} />
                                </td>
                                <td className="rate-cell">
                                  <div className="winrate">
                                    <div className="winrate-top">
                                      <span className="num winrate-value">{pct(c.rate)}</span>
                                    </div>
                                    <div className="winrate-bar" aria-hidden>
                                      <div style={{ width: `${c.rate * 100}%` }} />
                                    </div>
                                  </div>
                                </td>
                                <td className="right num">{weighted(c.games)}</td>
                                <td className="right num">
                                  {c.ownerOnly ? (
                                    <OwnerOnlyBadge />
                                  ) : (
                                    <ContributorsButton seasonId={current.seasonId} role={c.role} team={c.team} people={c.people} label={`${ROLE_LABEL[c.role]} 조합`} />
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="table-empty muted card">
                        {query ? `찾는 학생이 들어간 ${ROLE_LABEL[r]} 조합이 없어요.` : `아직 ${current.rules.minPeople}명 이상이 함께 기록한 ${ROLE_LABEL[r]} 조합이 없어요.`}
                      </p>
                    )}
                    <Pager {...page} label={`${ROLE_LABEL[r]} 조합`} targetId={`shared-${r}-table`} />
                  </section>
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}
