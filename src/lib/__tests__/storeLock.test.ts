import { it,expect,vi,afterEach } from 'vitest'
const document=vi.hoisted(()=>({held:false,active:0,maxActive:0,created:0,owner:'',acquiredAt:'',deleted:0,failDeleteOnce:false}))
vi.mock('googleapis',()=>({google:{auth:{GoogleAuth:class {}},firestore:()=>({projects:{databases:{documents:{
  createDocument:async(params:{requestBody:{fields:{owner:{stringValue:string},acquiredAt:{timestampValue:string}}}})=>{
    if(document.held) throw Object.assign(new Error('exists'),{code:409})
    document.held=true;document.created++
    document.owner=params.requestBody.fields.owner.stringValue
    document.acquiredAt=params.requestBody.fields.acquiredAt.timestampValue
  },
  get:async()=>{
    if(!document.held) throw Object.assign(new Error('not found'),{code:404})
    return {data:{updateTime:`t-${document.created}`,fields:{owner:{stringValue:document.owner},acquiredAt:{timestampValue:document.acquiredAt}}}}
  },
  delete:async(params:{'currentDocument.updateTime'?:string})=>{
    if(document.failDeleteOnce){document.failDeleteOnce=false;throw Object.assign(new Error('precondition'),{code:400})}
    if(params['currentDocument.updateTime']&&params['currentDocument.updateTime']!==`t-${document.created}`) throw Object.assign(new Error('precondition'),{code:400})
    document.held=false;document.deleted++
  },
}}}})}}))
afterEach(()=>{vi.unstubAllEnvs();vi.resetModules()})
it('独立した実行インスタンスのSheets書き込みをFirestoreで直列化する',async()=>{
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL','test@example.com');vi.stubEnv('GOOGLE_PRIVATE_KEY','fake');vi.stubEnv('GOOGLE_SPREADSHEET_ID','fake');vi.stubEnv('GOOGLE_DATASTORE_LOCK_PROJECT_ID','test')
  document.held=false;document.active=0;document.maxActive=0;document.created=0
  const first=await import('../storeLock');vi.resetModules();const second=await import('../storeLock')
  const write=async()=>{document.active++;document.maxActive=Math.max(document.maxActive,document.active);await new Promise(r=>setTimeout(r,10));document.active--}
  await Promise.all([first.withStoreWriteLock(write),second.withStoreWriteLock(write)])
  expect(document.maxActive).toBe(1);expect(document.created).toBe(2);expect(document.held).toBe(false)
})
it('分散ロック未設定では書き込み処理を実行しない',async()=>{
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL','test@example.com');vi.stubEnv('GOOGLE_PRIVATE_KEY','fake');vi.stubEnv('GOOGLE_SPREADSHEET_ID','fake');vi.stubEnv('GOOGLE_DATASTORE_LOCK_PROJECT_ID','')
  const {withStoreWriteLock}=await import('../storeLock');const write=vi.fn()
  await expect(withStoreWriteLock(write)).rejects.toThrow('GOOGLE_DATASTORE_LOCK_PROJECT_ID')
  expect(write).not.toHaveBeenCalled()
})
it('PostgreSQLをprimaryにする場合はローカル・Firestoreロックを使わない', async () => {
  vi.stubEnv('DATA_STORE', 'postgres')
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL', 'test@example.com')
  vi.stubEnv('GOOGLE_PRIVATE_KEY', 'fake')
  vi.stubEnv('GOOGLE_SPREADSHEET_ID', 'fake')
  vi.stubEnv('GOOGLE_DATASTORE_LOCK_PROJECT_ID', '')
  document.held = false
  document.created = 0
  const { withStoreWriteLock } = await import('../storeLock')
  const write = vi.fn().mockResolvedValue('saved')

  await expect(withStoreWriteLock(write)).resolves.toBe('saved')
  expect(write).toHaveBeenCalledOnce()
  expect(document.created).toBe(0)
})

const stubSheets=()=>{
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL','test@example.com');vi.stubEnv('GOOGLE_PRIVATE_KEY','fake');vi.stubEnv('GOOGLE_SPREADSHEET_ID','fake');vi.stubEnv('GOOGLE_DATASTORE_LOCK_PROJECT_ID','test')
}

it('期限切れで残ったFirestoreロックは引き継いで書き込める', async () => {
  stubSheets()
  document.held=true;document.owner='crashed';document.acquiredAt=new Date(Date.now()-10*60_000).toISOString();document.created=1;document.deleted=0
  const { withStoreWriteLock } = await import('../storeLock')
  await expect(withStoreWriteLock(async()=>'saved')).resolves.toBe('saved')
  expect(document.held).toBe(false)
  expect(document.deleted).toBe(2)
})

it('期限内のFirestoreロックは奪わず、待ってから保存処理中にする', async () => {
  stubSheets()
  vi.stubEnv('STORE_LOCK_WAIT_MS', '300')
  try {
    document.held=true;document.owner='other';document.acquiredAt=new Date().toISOString();document.created=1;document.deleted=0
    vi.stubEnv('STORE_LOCK_LEASE_MS', String(60 * 60_000))
    const { withStoreWriteLock, StoreBusyError } = await import('../storeLock')
    const write = vi.fn()
    await expect(withStoreWriteLock(write)).rejects.toBeInstanceOf(StoreBusyError)
    expect(write).not.toHaveBeenCalled()
    expect(document.owner).toBe('other')
    expect(document.deleted).toBe(0)
  } finally {
    document.held=false
  }
})

it('自分のロックが引き継がれていたら、解除で他人のロックを消さない', async () => {
  stubSheets()
  document.held=false;document.created=0;document.deleted=0
  const { withStoreWriteLock } = await import('../storeLock')
  await withStoreWriteLock(async () => {
    // 処理が長引いている間に、別のプロセスが期限切れとして引き継いだ
    document.owner='taker'
  })
  expect(document.held).toBe(true)
  expect(document.deleted).toBe(0)
  document.held=false
})

it('期限切れで残ったローカルロック（開発中の強制終了など）は引き継いで書き込める', async () => {
  const { mkdtemp, mkdir, writeFile, rm, access } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const pathModule = await import('node:path')
  const dir = await mkdtemp(pathModule.join(tmpdir(), 'lock-'))
  try {
    vi.stubEnv('LOCAL_DATA_DIR', dir)
    vi.stubEnv('GOOGLE_PRIVATE_KEY', '')
    const lock = pathModule.join(dir, '.write-lock')
    await mkdir(lock)
    await writeFile(pathModule.join(lock, 'owner.json'), JSON.stringify({ owner: 'crashed', acquiredAt: new Date(Date.now() - 10 * 60_000).toISOString() }))
    const { withStoreWriteLock } = await import('../storeLock')
    await expect(withStoreWriteLock(async () => 'saved')).resolves.toBe('saved')
    await expect(access(lock)).rejects.toThrow()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('期限は下限（60秒）より短くできない', async () => {
  vi.stubEnv('STORE_LOCK_LEASE_MS', '1000')
  const { lockLeaseMs, MIN_LOCK_LEASE_MS } = await import('../storeLock')
  expect(lockLeaseMs()).toBe(MIN_LOCK_LEASE_MS)
})

it('解除の直前に引き継がれて削除の前提条件が合わなくても、書き込みは成功として返す', async () => {
  stubSheets()
  document.held=false;document.created=0;document.deleted=0;document.failDeleteOnce=true
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    const { withStoreWriteLock } = await import('../storeLock')
    await expect(withStoreWriteLock(async () => 'saved')).resolves.toBe('saved')
    expect(warn).toHaveBeenCalled()
  } finally {
    warn.mockRestore()
    document.held=false
  }
})

it('期限切れのローカルロックを複数のプロセスが同時に引き継いでも、書き込みは同時に1つだけ', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const pathModule = await import('node:path')
  const dir = await mkdtemp(pathModule.join(tmpdir(), 'lock-race-'))
  try {
    vi.stubEnv('LOCAL_DATA_DIR', dir)
    vi.stubEnv('GOOGLE_PRIVATE_KEY', '')
    const lock = pathModule.join(dir, '.write-lock')
    await mkdir(lock)
    await writeFile(pathModule.join(lock, 'owner.json'), JSON.stringify({ owner: 'crashed', acquiredAt: new Date(Date.now() - 10 * 60_000).toISOString() }))
    const first = await import('../storeLock'); vi.resetModules(); const second = await import('../storeLock')
    let active = 0; let maxActive = 0
    const write = async () => { active++; maxActive = Math.max(maxActive, active); await new Promise((r) => setTimeout(r, 15)); active-- }
    await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? first : second).withStoreWriteLock(write)))
    expect(maxActive).toBe(1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

