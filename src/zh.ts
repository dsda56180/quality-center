import { Issue, SEVERITY_LABEL as SEVERITY_TEXT } from './model';

export interface RuleText {
  name: string;
  explain: string;
  advice: string;
  /** 中文风险说明：这条问题会造成什么后果、攻击者能做什么。缺省时按类别兜底 */
  risk?: string;
}

/** Checkstyle 常见规则的中文说明与修复建议 */
const CHECKSTYLE_ZH: Record<string, RuleText> = {
  UnusedImports: {
    name: '无用导入',
    explain: '导入了从未使用的类，增加编译负担并干扰阅读。',
    advice: '删除该 import 语句。可使用面板的「一键修复」自动处理。'
  },
  RedundantImport: {
    name: '重复导入',
    explain: '同一类被重复导入，或导入了 java.lang 等默认包。',
    advice: '删除多余 import。可用「一键修复」自动处理。'
  },
  ModifierOrder: {
    name: '修饰符顺序不规范',
    explain: '修饰符顺序不符合 Java 规范推荐顺序（可见性 → static → final → 其它）。',
    advice: '按规范重排，例如 static public final 改为 public static final。可用「一键修复」自动处理。'
  },
  SimplifyBooleanExpression: {
    name: '布尔表达式可简化',
    explain: '存在 x == true、!false 这类冗余布尔判断，逻辑绕且易读错。',
    advice: '直接使用布尔变量或用 ! 取反，例如 if (flag)。面板的「一键修复」可自动改写这类字面量比较。'
  },
  EmptyStatement: {
    name: '空语句',
    explain: '存在多余的分号，通常是逻辑遗漏或误输入。',
    advice: '删除多余分号；若是条件分支误写，需要补充真正的分支逻辑。'
  },
  DefaultComesLast: {
    name: 'default 分支位置不当',
    explain: 'switch 的 default 分支不在最后，影响可读性，也容易漏改。',
    advice: '把 default 分支移到 switch 末尾。'
  },
  StringLiteralEquality: {
    name: '字符串用 == 比较',
    explain: '使用 == 比较字符串实际上比较的是对象引用，而不是内容，容易得到错误结果。',
    advice: '改用 equals()，例如 "x".equals(value)，并注意调用方的空值处理。'
  },
  OneTopLevelClass: {
    name: '单文件多个顶层类',
    explain: '一个文件定义了多个顶层类，职责不清晰，不利于维护。',
    advice: '拆分到独立文件，保持一个文件一个顶层类。'
  },
  EqualsHashCode: {
    name: 'equals 与 hashCode 不匹配',
    explain: '重写了 equals 却没有重写 hashCode，对象放进 HashMap/HashSet 会出现异常行为。',
    advice: '同时重写 hashCode，保证 equals 相等的对象哈希值一致。'
  },
  IllegalImport: {
    name: '禁止的导入',
    explain: '导入了不推荐使用的包（例如 sun.* 内部 API），跨 JDK 版本不稳定。',
    advice: '替换为标准 API 或公开的第三方库。'
  }
};

/** Gitleaks 常见规则的中文说明 */
const GITLEAKS_ZH: Record<string, RuleText> = {
  'generic-api-key': {
    name: '疑似 API 密钥',
    explain: '代码中出现形似 API Key 的字符串，可能被第三方服务直接使用。',
    advice: '立即轮换该密钥，迁移到环境变量或配置中心，代码中只保留占位符；已提交到版本库的密钥应视为已泄露。'
  },
  'private-key': {
    name: '私钥文件内容',
    explain: '检测到私钥内容被直接写入代码或配置，泄露后攻击者可冒充服务身份。',
    advice: '立即作废并重新生成密钥对，私钥改由密钥管理服务或运行环境注入。'
  },
  'aws-access-token': {
    name: 'AWS 访问凭证',
    explain: '检测到 AWS Access Key，泄露后可能被用于操作云上资源并产生费用。',
    advice: '到 IAM 控制台禁用并轮换该凭证，改用实例角色或临时凭证，并检查是否已有异常调用记录。'
  },
  'github-pat': {
    name: 'GitHub 个人访问令牌',
    explain: '检测到 GitHub PAT，泄露后可读写仓库内容。',
    advice: '立即在 GitHub 设置中撤销该 Token，改用细粒度权限的 Token 或 GitHub App。'
  },
  'gitlab-pat': {
    name: 'GitLab 个人访问令牌',
    explain: '检测到 GitLab PAT，泄露后可访问私有仓库与 API。',
    advice: '立即在 GitLab 中吊销该 Token，并检查近期操作日志。'
  },
  'slack-access-token': {
    name: 'Slack 访问令牌',
    explain: '检测到 Slack Token，泄露后可读取消息或冒充机器人发言。',
    advice: '在 Slack 后台撤销该 Token 并重新签发。'
  },
  jwt: {
    name: 'JSON Web Token',
    explain: '代码中硬编码了 JWT，可能携带长期有效的身份凭证。',
    advice: '确认该 Token 的签发与过期策略，迁移到运行时注入，并缩短有效期。'
  },
  password: {
    name: '硬编码密码',
    explain: '代码中直接写入了密码，任何能读代码的人都能获取。',
    advice: '立即修改该密码，改为从环境变量或配置中心读取。'
  }
};

function fallbackGitleaks(rule: string): RuleText {
  const text = rule.toLowerCase();
  if (text.includes('key') || text.includes('token') || text.includes('secret')) {
    return {
      name: '疑似凭证泄露',
      explain: '代码中出现疑似密钥或令牌的字符串，可能被用于访问外部服务。',
      advice: '确认该值是否为真实凭证；如是，请立即轮换并迁移到环境变量或配置中心。'
    };
  }
  return {
    name: '疑似敏感信息',
    explain: '代码中出现可能不该提交到版本库的敏感内容。',
    advice: '确认内容性质，必要时移除并轮换相关凭证。'
  };
}

/** SpotBugs 缺陷类别中文名 */
export const SPOTBUGS_CATEGORY_LABEL: Record<string, string> = {
  SECURITY: '安全漏洞',
  CORRECTNESS: '逻辑正确性',
  MALICIOUS_CODE: '可变对象暴露',
  BAD_PRACTICE: '不良实践',
  PERFORMANCE: '性能问题',
  STYLE: '可疑代码',
  I18N: '国际化'
};

/**
 * SpotBugs / FindSecBugs 常见缺陷类型的中文说明与修复建议。
 * 未收录的类型回退到类别说明 + 原始英文短描述，避免丢失信息。
 */
const SPOTBUGS_ZH: Record<string, RuleText> = {
  EI_EXPOSE_REP: {
    name: '返回可变内部对象引用',
    explain: 'getter 直接返回了内部可变对象（如 List、Date、数组），外部修改会绕过封装破坏对象状态。',
    advice: '返回防御性拷贝（new ArrayList<>(list)、date.clone()）或不可变视图（Collections.unmodifiableList）。',
    risk: '调用方拿到引用后可以直接改你的内部状态：缓存里的集合被清空、实体字段被改，问题出现在别的类里，排查时很难找到源头。'
  },
  EI_EXPOSE_REP2: {
    name: '保存了外部可变对象引用',
    explain: '构造器或 setter 直接保存了外部传入的可变对象，调用方后续修改会影响本对象内部状态。',
    advice: '保存前做防御性拷贝，或改用不可变类型（List.copyOf / ImmutableList）。',
    risk: '对象状态不再由自己掌控：调用方改了一次入参集合，之后所有读到该对象的线程都看到被改过的内容。'
  },
  SE_NO_SERIALVERSIONID: {
    name: '缺少 serialVersionUID',
    explain: '类实现了 Serializable 但没有显式声明 serialVersionUID，类结构微调就会导致反序列化失败。',
    advice: '显式声明 private static final long serialVersionUID = 1L;（或按实际版本号维护）。',
    risk: '给类加一个字段，Redis 里/队列里积压的旧对象就反序列化失败（InvalidClassException），发布瞬间大量报错。'
  },
  REC_CATCH_EXCEPTION: {
    name: '捕获过于宽泛的异常',
    explain: '捕获了 Exception，会把编程错误（空指针、类型转换）也一并吞掉，问题被隐藏。',
    advice: '只捕获确实会抛出的具体异常，其余异常向上抛出。'
  },
  DE_MIGHT_IGNORE: {
    name: '异常被静默忽略',
    explain: 'catch 块中没有做任何处理，异常被吞掉，出错时无从排查。',
    advice: '至少记录日志，或转换为业务异常抛出，不要留空 catch。'
  },
  NP_NULL_ON_SOME_PATH_FROM_RETURN_VALUE: {
    name: '返回值可能为空',
    explain: '调用了可能返回 null 的方法，随后直接解引用，存在空指针风险。',
    advice: '使用前判空、用 Optional 包裹返回值，或在方法签名上明确 @NonNull/@Nullable。'
  },
  NP_NULL_ON_SOME_PATH_EXCEPTION: {
    name: '异常路径空指针',
    explain: '在异常处理路径上存在空指针解引用，异常发生时可能引发二次异常。',
    advice: '异常分支中同样要做空值判断，并避免在 finally 中访问可能未初始化的对象。'
  },
  HRS_REQUEST_PARAMETER_TO_HTTP_HEADER: {
    name: 'HTTP 响应头注入',
    explain: '把请求参数直接写入 HTTP 响应头，攻击者可注入 CRLF 实施响应拆分、会话固定或缓存投毒。',
    advice: '对写入响应头的值做白名单校验并剔除 \\r\\n，必要时改用 URL 重定向并做目标校验。'
  },
  RCN_REDUNDANT_NULLCHECK_OF_NONNULL_VALUE: {
    name: '冗余空值判断',
    explain: '对已知非空的值做了判空，说明代码对方法契约理解有误，容易掩盖真实缺陷。',
    advice: '删除冗余判空，或在方法上补全 @Nullable 注解让检查保持有效。'
  },
  NM_CONFUSING: {
    name: '方法名易混淆',
    explain: '存在仅大小写或极相似的方法名，容易误调用，阅读时难以区分。',
    advice: '重命名其中一个方法，使名称语义可区分。'
  },
  DM_CONVERT_CASE: {
    name: '大小写转换未指定 Locale',
    explain: '未指定 Locale 的大小写转换在土耳其语等环境会产生错误结果（i/I 转换异常）。',
    advice: '使用 toUpperCase(Locale.ROOT) / toLowerCase(Locale.ROOT)。'
  },
  UWF_FIELD_NOT_INITIALIZED_IN_CONSTRUCTOR: {
    name: '字段可能未初始化',
    explain: '字段没有在构造器中初始化，却被直接解引用，运行期可能空指针。',
    advice: '在构造器或声明处初始化该字段，使用前补空值判断。'
  },
  URF_UNREAD_FIELD: {
    name: '字段从未被读取',
    explain: '字段只写不读，通常是被废弃的残留代码，也可能是漏写了使用逻辑。',
    advice: '确认无用后删除；若原本打算使用，补全相关逻辑。'
  },
  DP_DO_INSIDE_DO_PRIVILEGED: {
    name: '特权操作缺少 doPrivileged',
    explain: '在启用 SecurityManager 的环境下，敏感操作应在 AccessController.doPrivileged 中执行。',
    advice: '用 AccessController.doPrivileged 包裹敏感操作；JDK 17+ 已弃用 SecurityManager，可评估直接移除相关依赖。'
  },
  OS_OPEN_STREAM_EXCEPTION_PATH: {
    name: '异常路径未关闭流',
    explain: '方法在异常路径上可能没有关闭打开的流，长期运行会耗尽文件句柄。',
    advice: '改用 try-with-resources 管理所有 Closeable 资源。'
  },
  RV_RETURN_VALUE_IGNORED_BAD_PRACTICE: {
    name: '忽略了有意义的返回值',
    explain: '方法返回值表示操作结果（如 File.delete、File.mkdir），忽略后无法感知失败。',
    advice: '检查并处理返回值，失败时记录日志或抛出异常。'
  },
  UPM_UNCALLED_PRIVATE_METHOD: {
    name: '私有方法未被调用',
    explain: '私有方法没有任何调用点，属于死代码，可能是重构遗留。',
    advice: '确认后删除；若为预留能力，应补充调用方或改为可见性更明确的 API。'
  },
  SIO_SUPERFLUOUS_INSTANCEOF: {
    name: '多余的 instanceof',
    explain: '对已确定类型的对象再做 instanceof，判断永远为真，属于无效代码。',
    advice: '删除该判断，直接使用对象。'
  },
  WMI_WRONG_MAP_ITERATOR: {
    name: 'Map 迭代方式低效',
    explain: '用 keySet 遍历后再 get(key)，每次都要再次查找，大 Map 下性能损耗明显。',
    advice: '改用 entrySet() 遍历，或 Java 8 的 forEach。'
  },
  UC_USELESS_OBJECT: {
    name: '创建了未使用的对象',
    explain: '对象创建后未被使用，属于无效开销，也可能是漏调用。',
    advice: '删除无用的对象创建；若本就该使用，补全调用逻辑。'
  },
  DLS_DEAD_LOCAL_STORE: {
    name: '局部变量赋值后未使用',
    explain: '局部变量赋值后没有被读取，后面的赋值覆盖了它，属于死存储。',
    advice: '删除无用赋值，保留真正生效的赋值。'
  },
  ICAST_INTEGER_MULTIPLY_CAST_TO_LONG: {
    name: '乘法溢出后才转 long',
    explain: '先做 int 乘法再转 long，乘法阶段就可能溢出，结果错误。',
    advice: '在乘法前就把操作数转为 long，例如 (long) a * b。'
  },
  ST_WRITE_TO_STATIC_FROM_INSTANCE_METHOD: {
    name: '实例方法写静态字段',
    explain: '实例方法修改静态字段，多实例场景下会产生共享状态竞争，行为难以推理。',
    advice: '改为静态方法或通过依赖注入管理状态，避免实例方法写静态可变字段。'
  },
  SIC_INNER_SHOULD_BE_STATIC_ANON: {
    name: '匿名内部类可改为静态',
    explain: '匿名内部类没有引用外部实例，可以改为静态内部类，避免隐式持有外部引用。',
    advice: '提取为 private static 的具名内部类。'
  },
  SQL_INJECTION: {
    name: 'SQL 注入',
    explain: 'SQL 语句通过字符串拼接引入外部输入，攻击者可篡改查询逻辑。',
    advice: '改用 PreparedStatement 参数化查询，禁止拼接用户输入。'
  },
  COMMAND_INJECTION: {
    name: '命令注入',
    explain: '外部输入被拼接进系统命令，攻击者可执行任意命令。',
    advice: '避免调用 shell，改用参数数组并做白名单校验，禁止拼接用户输入。'
  },
  PATH_TRAVERSAL_IN: {
    name: '路径穿越',
    explain: '外部输入直接参与文件路径拼接，攻击者可用 ../ 读取任意文件。',
    advice: '对路径做规范化（getCanonicalPath）并校验必须位于允许的基目录之内。'
  },
  XSS_SERVLET: {
    name: '跨站脚本（XSS）',
    explain: '未编码的用户输入被写回页面，攻击者可注入脚本窃取会话。',
    advice: '输出前做 HTML 编码，或使用框架自带的转义机制，避免直接拼接 HTML。'
  },
  XXE_XMLSTREAMREADER: {
    name: 'XML 外部实体注入（XXE）',
    explain: '解析 XML 时未禁用外部实体，攻击者可读取本地文件或发起内网请求。',
    advice: '禁用 DTD 与外部实体（setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)）。'
  },
  HARD_CODE_PASSWORD: {
    name: '硬编码密码',
    explain: '代码中直接写入了密码，源码泄露即凭证泄露。',
    advice: '迁移到环境变量或配置中心，并立即轮换已暴露的密码。'
  },
  CRLF_INJECTION_LOGS: {
    name: '日志注入',
    explain: '未过滤的外部输入写入日志，攻击者可伪造日志行，干扰审计。',
    advice: '记录前剔除 \\r\\n 等换行字符。',
    risk: '攻击者能让日志里出现伪造的成功/失败记录，事后审计无法区分真假；严重时污染日志采集导致查询与告警失效。'
  },

  // ===== 以下按真实扫描命中补齐：每条都写清“真实问题 + 会造成什么 + 怎么收口” =====
  SPRING_ENDPOINT: {
    name: 'Spring 端点标记（不是缺陷）',
    explain: 'FindSecBugs 把 Spring 控制器方法标记为“外部输入入口”，供它的污点分析追踪数据来源；这一条本身没有对应的错代码，也不是漏洞。',
    advice: '当作入口索引使用：只用来看哪些方法接收外部请求，不要改代码，也不要计入待修项（规则族里已设为“仅展示”）。',
    risk: '单独看没有风险。危险的是把它当成“问题”计入分母：834 条标记会把真实问题淹掉，让人以为工程量很大。'
  },
  SE_BAD_FIELD: {
    name: 'Serializable 类含不可序列化字段',
    explain: '类实现了 Serializable，但某个字段的类型本身不可序列化，也没有声明 transient。序列化时该字段被跳过，反序列化后变成 null 或默认值，或者直接抛 NotSerializableException。',
    advice: '把不可序列化字段声明为 transient 并在 readObject 后自行重建，或换成可序列化类型；先确认这个对象是否真的需要走序列化通道。',
    risk: '对象跨进程/缓存（Redis、Session、MQ）时状态悄悄丢失，典型表现是“线上偶发字段为 null”而不是报错，排查成本很高。'
  },
  BEAN_PROPERTY_INJECTION: {
    name: 'Bean 属性批量注入',
    explain: '用 BeanUtils.copyProperties 或 setProperty 把外部可控的参数名映射到对象属性。攻击者可以提交不在预期列表里的属性名（如 class、classLoader 或业务敏感字段），写进对象。',
    advice: '改成显式逐字段赋值或带属性白名单的映射（MapStruct/手写 setter）；必须用反射时校验属性名在允许集合内。',
    risk: '越权修改对象状态甚至触发类加载，Spring4Shell 就是这条路径导致的远程代码执行；最低也是权限绕过。'
  },
  NM_FIELD_NAMING_CONVENTION: {
    name: '字段命名不符合规范',
    explain: '字段名不是 lowerCamelCase（含下划线、大写开头，或全大写但不是 static final），与项目其它代码不一致。',
    advice: '按驼峰规范重命名；如果已被 JSON/MyBatis/配置引用，改名要同步映射注解，避免线上字段变 null。',
    risk: '没有直接安全风险；真正的问题是框架按名映射时写错名字不会报错，只会静默拿到 null。'
  },
  DM_DEFAULT_ENCODING: {
    name: '依赖平台默认编码',
    explain: 'new String(bytes)、getBytes()、InputStreamReader/FileReader 没有显式指定字符集，结果取决于运行机器的 file.encoding。',
    advice: '显式传 StandardCharsets.UTF_8（或协议规定的编码），禁止裸用 getBytes()/new String(byte[])。',
    risk: 'Linux 与 Windows 默认编码不同（UTF-8 vs GBK），同一份数据在开发机和服务器上乱码或截断；涉及签名、摘要、报文解析时会直接校验失败。'
  },
  IMPROPER_UNICODE: {
    name: 'Unicode 大小写/归一化处理不当',
    explain: '用 toLowerCase()/toUpperCase() 或简单比较处理安全相关字符串（口令、路径、文件名、黑名单关键字），没有考虑 Unicode 等价字符（如 ﬁ、Kelvin 符号 K、全长字母）。',
    advice: '安全比较用 equals 或常量时间比较，不要靠大小写转换；必须转换时显式指定 Locale.ROOT，并先做 NFKC 归一化。',
    risk: '攻击者用等价字符绕过黑名单或大小写校验：上传 .jsp 被拦，但用全长字母的 .jｓp 就通过了。'
  },
  MS_MUTABLE_COLLECTION: {
    name: '可变集合暴露为公开静态常量',
    explain: 'public static 的集合/数组常量没有做不可变包装，任何调用方都能 add/clear，等于把全局状态交给所有代码改。',
    advice: '改成 private static final，对外暴露不可变视图（Collections.unmodifiableSet / List.copyOf / ImmutableList）。',
    risk: '白名单、后缀表、枚举缓存被意外或恶意清空，校验直接失效（比如上传后缀白名单变成空集合），而且问题极难复现。'
  },
  SERVLET_HEADER: {
    name: '直接信任请求头',
    explain: '代码直接用 request.getHeader(...) 的值做安全判断或落库（X-Forwarded-For、Referer、User-Agent 等）。',
    advice: '只信任网关写入并覆盖过的头；取客户端 IP 走受信代理链解析，其余头一律当不可信输入校验。',
    risk: '请求头完全由客户端控制，可以伪造来源 IP 绕过白名单与限流、伪造 UA 绕过风控、污染审计日志。'
  },
  INFORMATION_EXPOSURE_THROUGH_AN_ERROR_MESSAGE: {
    name: '异常信息泄露',
    explain: '把异常 message 或堆栈直接返回给前端、写进接口响应，其中可能带 SQL、绝对路径、内网地址、类名和框架版本。',
    advice: '对外只返回统一错误码与追踪 ID，详细堆栈只进服务端日志；生产环境关闭详细错误页。',
    risk: '给攻击者送情报：SQL 报错直接暴露表名字段、堆栈暴露依赖版本（可对照 CVE 找利用）、路径暴露部署结构。'
  },
  HTTP_RESPONSE_SPLITTING: {
    name: 'HTTP 响应头注入（CRLF）',
    explain: '把外部输入拼进 setHeader/addHeader 或 Cookie 值，没有过滤回车换行。',
    advice: '响应头值只允许安全字符集，对外部输入做白名单校验并剔除 CR/LF，必要时用框架的编码 API。',
    risk: '攻击者能注入额外响应头或提前结束响应体，实现响应拆分、会话固定、缓存投毒，配合反射还能打 XSS。'
  },
  EQ_OVERRIDING_EQUALS_NOT_SYMMETRIC: {
    name: 'equals 不对称',
    explain: '子类重写了 equals 但父类没有，或两边判断的字段不一致，出现 a.equals(b)=true 而 b.equals(a)=false。',
    advice: 'equals/hashCode 成对重写且判断同一组字段；跨继承体系比较用 getClass() 而不是 instanceof，或改用组合。',
    risk: '放进 HashSet/HashMap 后 contains、去重、权限校验的结果不确定，可能出现重复数据或缓存命中错误。'
  },
  NM_METHOD_NAMING_CONVENTION: {
    name: '方法命名不符合规范',
    explain: '方法名不是 lowerCamelCase（含下划线、大写开头）。',
    advice: '按驼峰规范重命名，并检查是否有按名引用的配置或映射需要同步。',
    risk: '没有直接安全影响；主要影响按名反射调用（Spring、MapStruct、MyBatis、Jackson），写错名字会静默失效。'
  },
  MS_SHOULD_BE_FINAL: {
    name: '静态字段应声明 final',
    explain: 'public/protected 的静态字段没有 final，任何代码都能改它的值（常见于日期格式、常量字符串）。',
    advice: '能不变就加 final；确实需要可变时改成 private 并提供受控访问方法。',
    risk: '全局共享值被改后所有线程一起受影响，比如日期格式被改成非法模式，全站解析同时失败。'
  },
  MS_MUTABLE_COLLECTION_PKGPROTECT: {
    name: '包内可见的可变集合',
    explain: '静态集合只有包级可见，但仍是可变对象，同包任何类都能修改。',
    advice: '改成 private + 不可变视图，对外只暴露只读方法。',
    risk: '同包代码误改共享集合，常量表在不同模块表现不一致，排查时只会看到“有时对有时不对”。'
  },
  BX_UNBOXING_IMMEDIATELY_REBOXED: {
    name: '拆箱后立刻装箱',
    explain: '把包装类型拆成基本类型后又马上装箱回包装类型，多一次对象创建；对象为 null 时会直接 NPE。',
    advice: '直接用包装类型传参或比较（equals / Objects.equals），避免中间拆箱；可能为 null 的值先判空。',
    risk: '高频路径放大 GC；更实际的是 null 拆箱抛空指针，出现在金额/统计计算里会直接中断业务。'
  },
  WEAK_FILENAMEUTILS: {
    name: '文件名工具未过滤空字节',
    explain: 'FilenameUtils.getExtension/getName 不处理 \\0，文件名里带空字节时，“校验用的扩展名”与“真正落盘的文件名”不一致。',
    advice: '取扩展名前剔除 \\0 与控制字符，再做白名单校验；落盘文件名由服务端生成，不用客户端原名。',
    risk: '校验看到 .jpg、系统实际写成 .jsp（.jpg\\0.jsp），任意文件上传、进一步 getshell。'
  },
  SF_SWITCH_NO_DEFAULT: {
    name: 'switch 缺少 default',
    explain: 'switch 没有 default 分支，遇到未枚举的取值时静默什么都不做。',
    advice: '补 default：要么抛 IllegalArgumentException，要么记录告警并走兜底逻辑。',
    risk: '新增枚举值或异常输入时流程静默跳过，状态机停在中间态（订单卡住、消息未投递），表现是数据不一致而不是报错。'
  },
  NP_NULL_PARAM_DEREF: {
    name: '向非空参数传了 null',
    explain: '调用点把可能为 null 的值传给了约定非空的参数，被调用方直接使用该参数。',
    advice: '调用前判空并给出业务兜底；被调用方对关键参数做 requireNonNull，让错误尽早暴露。',
    risk: '运行时空指针，通常出现在边界数据（缺失字段、可选配置）上，导致整条链路失败。'
  },
  SS_SHOULD_BE_STATIC: {
    name: '字段可改为 static',
    explain: '实例字段在所有实例里取值都相同（只读常量），却按实例保存，每个对象多一份。',
    advice: '改成 static final（必要时 private），常量统一放常量类。',
    risk: '没有直接风险；容易让人以为是每实例状态而去改它，结果改了共享逻辑。'
  },
  URF_UNREAD_PUBLIC_OR_PROTECTED_FIELD: {
    name: '公开字段从未被读取',
    explain: 'public/protected 字段在本工程内没有任何读取点。',
    advice: '确认外部（反射/序列化/子类）是否真的使用；否则降级可见性或删除。',
    risk: '通常是重构残留，容易被当成有效配置继续维护，也可能暴露不该公开的内部状态。'
  },
  URLCONNECTION_SSRF_FD: {
    name: '服务端请求伪造（SSRF）',
    explain: 'URL 由外部参数拼接后直接 openConnection，服务端替攻击者发起请求。',
    advice: '目标地址走白名单（域名/IP+端口），禁止跟随重定向，解析后校验 IP 不在内网段，出网走统一代理。',
    risk: '攻击者可探测内网端口、读取云主机元数据拿临时凭证、访问内网管理后台，是横向渗透最常见的入口。'
  },
  OBL_UNSATISFIED_OBLIGATION: {
    name: '流/资源未在异常路径释放',
    explain: '方法里打开的流或连接在异常分支没有关闭，只有正常路径会 release。',
    advice: '改用 try-with-resources，保证所有出口都关闭。',
    risk: '异常反复发生时文件句柄/连接泄漏，最终 Too many open files 或连接池耗尽，整个服务不可用。'
  },
  MS_EXPOSE_REP: {
    name: '公开静态方法返回可变内部对象',
    explain: '静态工具方法直接返回内部缓存的集合/数组，调用方拿到就能改。',
    advice: '返回不可变副本或只读视图，禁止暴露原始引用。',
    risk: '全局缓存的字典/配置被调用方改掉，其它模块读到被污染的数据，表现为“数据忽然变了”。'
  },
  MS_PKGPROTECT: {
    name: '静态字段应改为包内可见',
    explain: 'public 静态可变字段只有本包在用，却对外完全开放。',
    advice: '收窄为 private 或包级可见，需要对外时提供只读访问方法。',
    risk: '任何代码都能改写共享状态，形成跨模块隐式耦合与数据被篡改。'
  },
  NP_NULL_ON_SOME_PATH: {
    name: '可能对 null 解引用',
    explain: '某个分支下变量可能为 null，随后直接调用方法或取属性。',
    advice: '在使用点之前判空并给出兜底；用 Optional 或 @Nullable/@NonNull 把契约写清。',
    risk: '空指针中断业务（首次请求、缓存未命中、配置缺省时最常触发），表现为偶发 500。'
  },
  NP_LOAD_OF_KNOWN_NULL_VALUE: {
    name: '读取已知为 null 的值',
    explain: '变量在该路径上已经确定为 null，这次读取必然拿到 null（通常是比较或日志打印写错了变量）。',
    advice: '核对变量名，改用真正要判断的对象；该分支确实无需处理就删掉。',
    risk: '判断条件永远走同一分支、日志永远打印 null，真正的逻辑等于没写，问题被长期掩盖。'
  },
  NM_SAME_SIMPLE_NAME_AS_SUPERCLASS: {
    name: '类名与父类同名',
    explain: '自定义类与父类（或框架类）简单名相同，例如自定义 DateUtils 继承 Apache 的 DateUtils。',
    advice: '改成能区分的名字（XxxSupport / XxxHelper），不要与父类同名。',
    risk: 'import 混淆会静默调用到另一个类的方法，编译不报错、行为完全不对，这类 bug 很难在设计评审里看出来。'
  },
  RC_REF_COMPARISON: {
    name: '用 == 比较包装类型',
    explain: '对 Integer/Long 等包装类型用 == 比较，比的是对象引用而不是数值。',
    advice: '改用 equals 或 Objects.equals，或拆箱成基本类型比较（注意 null）。',
    risk: '超出 -128~127 缓存范围后相同数值也判为不等，权限、状态、金额判断随机出错，小数据量的测试环境发现不了。'
  },
  DMI_INVOKING_TOSTRING_ON_ARRAY: {
    name: '对数组调用 toString',
    explain: '数组的 toString() 返回 [I@1a2b3c 这类哈希，不是数组内容。',
    advice: '用 Arrays.toString / Arrays.deepToString 或 String.join 拼内容。',
    risk: '日志里看不到真实数据、签名/比对必然失败：签名校验会把正确请求判成非法，审计日志也无法追溯。'
  },
  NP_NONNULL_RETURN_VIOLATION: {
    name: '非空返回值可能返回 null',
    explain: '方法声明或注解为非空返回，但存在返回 null 的分支。',
    advice: '兜底返回空集合/空对象/Optional.empty()，或把契约改成可空并让调用方处理。',
    risk: '调用方按契约不判空就直接用，空指针只在异常兜底分支触发，往往线上才出现。'
  },
  NP_BOOLEAN_RETURN_NULL: {
    name: 'boolean 返回值可能为 null',
    explain: '方法返回 Boolean 却在某些分支返回 null，调用方按 boolean 使用会拆箱。',
    advice: '返回基本类型 boolean 并明确默认值；确实需要三态时改返回枚举，不要用 null 表达。',
    risk: '拆箱即空指针；或者把“未配置”误当成 false，导致开关静默失效。'
  },
  DB_DUPLICATE_BRANCHES: {
    name: '两个分支代码完全相同',
    explain: 'if/else 或 switch 的两个分支逻辑一模一样，通常是复制粘贴后漏改。',
    advice: '核对业务意图：该合并就合并，该区分就补上差异逻辑。',
    risk: '本应不同的处理走了同一套逻辑（两种失败类型用同一个补偿动作），数据被错误处理且没有任何报错。'
  },
  SERVLET_PARAMETER: {
    name: '直接使用请求参数做安全判断',
    explain: 'getParameter/getParameterNames 的值被直接用于分支、SQL、文件路径或回显。',
    advice: '服务端做白名单校验与类型转换；敏感操作以服务端会话身份为准，不以参数为准。',
    risk: '参数完全由客户端控制，绕过前端校验直接构造越权、注入、路径穿越。'
  },
  UUF_UNUSED_FIELD: {
    name: '字段从未被使用',
    explain: '声明并可能赋值的字段在工程内没有任何读取点。',
    advice: '删除，或用 @JsonIgnore/transient 明确排除。',
    risk: '维护者会误以为存在有效状态；序列化时还会把无用字段带给外部。'
  },
  REDOS: {
    name: '正则拒绝服务（ReDoS）',
    explain: '正则表达式含嵌套量词或回溯爆炸结构，且匹配对象是外部可控的长字符串。',
    advice: '改写正则避免嵌套量词，或限制输入长度与匹配超时；必要时改用非回溯引擎。',
    risk: '攻击者提交一条特制字符串就能让线程长时间占满 CPU，几十个请求即可拖垮服务，成本极低。'
  },
  NP_PARAMETER_MUST_BE_NONNULL_BUT_MARKED_AS_NULLABLE: {
    name: '可空标注传给非空参数',
    explain: '参数在注解上标为可空，方法体却按非空使用，契约自相矛盾。',
    advice: '统一契约：要么标非空并校验，要么判空兜底，不要两边含糊。',
    risk: '调用方按注解传 null 就空指针；静态检查结论与真实行为不一致，问题被推迟到运行期。'
  },
  PZLA_PREFER_ZERO_LENGTH_ARRAYS: {
    name: '应返回空数组而不是 null',
    explain: '返回数组的方法在没有数据时返回 null。',
    advice: '无数据返回 new T[0] 或空集合，保持“永远可遍历”的契约。',
    risk: '调用方遍历前必须判空，漏判即空指针，新增调用点时很容易踩到。'
  },
  RV_CHECK_FOR_POSITIVE_INDEXOF: {
    name: 'indexOf 结果判断方式错误',
    explain: '用 indexOf(...) > 0 判断“包含”，但 indexOf 在开头命中时返回 0。',
    advice: '改为 indexOf(...) >= 0 或直接用 contains。',
    risk: '字符串以目标开头时被判成“不包含”，黑白名单、前缀校验会被绕过或业务分支走错。'
  },
  SPRING_CSRF_PROTECTION_DISABLED: {
    name: '关闭了 CSRF 防护',
    explain: 'Spring Security 配置里 disable() 了 csrf，浏览器携带 Cookie 的写操作不再校验来源令牌。',
    advice: '恢复 CSRF 防护；纯 Token、无 Cookie 的接口可单独豁免并写清理由。',
    risk: '攻击者诱导已登录用户打开恶意页面即可代发转账、改配置请求，是能直接造成业务损失的严重问题。'
  },
  PERMISSIVE_CORS: {
    name: 'CORS 允许任意来源',
    explain: 'CORS 配成 allowedOrigins("*") 且允许携带凭证，或对任意 Origin 原样回显。',
    advice: '改成明确来源白名单；带凭证时禁止 "*"，校验 Origin 后再回显。',
    risk: '任意站点都能以用户身份读取接口响应，配合 Cookie 可窃取数据、执行越权操作。'
  },
  SQL_INJECTION_JDBC: {
    name: 'JDBC 注入',
    explain: 'SQL 通过字符串拼接后交给 prepareStatement/execute，外部输入进入了语句结构。',
    advice: 'SQL 用 ? 占位 + setXxx 绑定参数；动态表名/排序字段用白名单映射，不拼接。',
    risk: '可改写 SQL、绕过条件、联合查询其它表，直接读取或篡改业务数据。'
  },
  PATH_TRAVERSAL_OUT: {
    name: '路径穿越（写文件）',
    explain: '写文件的路径由外部输入拼接，没有限制在允许目录内。',
    advice: '规范化路径并校验前缀在允许目录内；文件名由服务端生成。',
    risk: '用 ../ 覆盖任意可写文件（配置、计划任务、Web 目录下的脚本），可演变成持久化控制服务器。'
  },
  UNENCRYPTED_SOCKET: {
    name: '明文 Socket 传输',
    explain: '使用普通 Socket 传输业务数据，没有走 TLS。',
    advice: '改用 TLS（SSLSocket/Https）并校验服务端证书；短期无法改造时至少限制在受信内网并评估数据敏感度。',
    risk: '同网段抓包即可读取或篡改内容（含凭证与业务单据），跨机房或云环境下等同公开传输。'
  },
  DMI_RANDOM_USED_ONLY_ONCE: {
    name: '每次新建 Random 只用一次',
    explain: '每次调用都 new Random() 取一个值，种子来自时间，短时间内取值高度相关。',
    advice: '复用同一个 Random 实例或使用 ThreadLocalRandom；安全场景改用 SecureRandom。',
    risk: '生成的编号/令牌可预测或碰撞，用于单号、验证码、临时凭证时会造成重复或可被猜出。'
  },
  PREDICTABLE_RANDOM: {
    name: '使用可预测的随机数',
    explain: 'java.util.Random 是线性同余伪随机，观察少量输出即可推算后续值。',
    advice: '安全用途一律 SecureRandom；纯展示类随机可以保留 Random。',
    risk: '用于令牌、验证码、密码盐、重置链接时会话可被预测，导致账号被接管。'
  },
  DM_BOXED_PRIMITIVE_FOR_PARSING: {
    name: '用包装类解析基本类型',
    explain: 'new Integer(...) / Integer.valueOf 之类用于解析字符串，产生多余对象且语义绕。',
    advice: '用 Integer.parseInt / Long.parseLong 等静态解析方法。',
    risk: '没有直接安全风险；高频解析路径增加 GC 压力，new Integer 已废弃，迁移新版 JDK 会编译失败。'
  },
  ES_COMPARING_STRINGS_WITH_EQ: {
    name: '用 == 比较字符串',
    explain: '字符串用 == / != 比较，比的是引用。',
    advice: '改用 equals / Objects.equals，常量放前面避免空指针。',
    risk: '内容相同也可能判为不等（拼接或反序列化得到的字符串尤其明显），鉴权、状态判断偶发失效。'
  },
  SQL_PREPARED_STATEMENT_GENERATED_FROM_NONCONSTANT_STRING: {
    name: '预编译语句由变量生成',
    explain: 'SQL 文本来自变量（拼接、配置或外部输入）再 prepareStatement，预编译就失去了防注入意义。',
    advice: 'SQL 文本保持常量，变量一律走占位符；必须动态的部分用白名单枚举拼。',
    risk: '只要变量含外部输入就等于字符串拼接注入；含动态表名时还可能越权访问其它表。'
  },
  SERVLET_CONTENT_TYPE: {
    name: '信任请求的 Content-Type',
    explain: '按客户端提交的 Content-Type 决定解析方式。',
    advice: '服务端按接口约定固定解析方式，必要时校验 Content-Type 在白名单内。',
    risk: '攻击者可伪造类型让服务端按错误格式解析（把表单当 JSON），绕过校验或触发解析异常。'
  },
  DCN_NULLPOINTER_EXCEPTION: {
    name: '捕获 NullPointerException',
    explain: '显式 catch NPE 当流程控制用。',
    advice: '找出为空的原因并在源头判空，不要靠捕获 NPE 兜底。',
    risk: '把真正的编程错误吞成正常分支，根因长期被掩盖；后续改动会让兜底失效并突然报错。'
  },
  SIC_INNER_SHOULD_BE_STATIC: {
    name: '内部类可改为静态',
    explain: '成员内部类没有引用外部实例，却持有隐式外部引用。',
    advice: '改为 static 内部类。',
    risk: '没有直接安全风险；外部对象无法释放造成内存泄漏，序列化时还会连带外部实例。'
  },
  OBL_UNSATISFIED_OBLIGATION_EXCEPTION_EDGE: {
    name: '异常路径资源未释放',
    explain: '流或连接只在正常路径关闭，异常边上没有关闭（与 OBL_UNSATISFIED_OBLIGATION 同类，但只在异常边触发）。',
    advice: '统一用 try-with-resources 管理。',
    risk: '异常时句柄泄漏，长时间运行后耗尽文件描述符或连接池。'
  },
  DC_PARTIALLY_CONSTRUCTED: {
    name: '暴露未初始化完成的对象',
    explain: '构造过程中就把 this 发布出去（注册监听、放进静态集合、启动线程），其它线程可能看到半初始化状态。',
    advice: '构造完成后再注册/发布；需要异步启动时用工厂方法在构造结束后触发。',
    risk: '读到未赋值的字段（final 语义被破坏），出现随机空值或错误配置，极难复现。'
  },
  MS_OOI_PKGPROTECT: {
    name: '应移出接口的静态可变字段',
    explain: '接口里的字段隐式 public static final，但值是可变对象，等价于全局可变常量。',
    advice: '移到 final 常量类并做不可变包装，接口只保留方法声明。',
    risk: '任何实现类都能改写该对象，协议常量被污染后收发两端行为不一致。'
  },
  DMI_HARDCODED_ABSOLUTE_FILENAME: {
    name: '硬编码绝对路径',
    explain: '代码里写死 /tmp/xxx 或 C:\\xxx 这类绝对路径。',
    advice: '路径改为配置项或相对工作目录；写入目录使用受控临时目录并校验权限。',
    risk: '换环境即失败；路径若落在可写目录且被外部影响，可能被替换成攻击者控制的文件。'
  },
  LI_LAZY_INIT_STATIC: {
    name: '静态字段懒初始化不正确',
    explain: '静态字段用非同步的懒初始化（if (x == null) x = ...）。',
    advice: '改成静态初始化块或 final 常量，或用 holder 类 / 双重检查 + volatile。',
    risk: '并发下重复初始化或读到 null，定时任务、连接池可能被创建多份或直接用空对象。'
  },
  SBSC_USE_STRINGBUFFER_CONCATENATION: {
    name: '循环内字符串拼接',
    explain: '在循环里用 += 拼字符串，每次都新建对象。',
    advice: '改用 StringBuilder。',
    risk: '没有直接安全风险；拼接量大时 CPU 与 GC 飙升，批量任务耗时成倍增长。'
  },
  DM_NUMBER_CTOR: {
    name: '用构造器创建数字包装对象',
    explain: 'new Integer/Long/Double(...) 已废弃且必然新建对象。',
    advice: '改用 valueOf 或直接使用基本类型。',
    risk: '没有直接安全风险；高频路径放大 GC，新版 JDK 移除构造器后会编译失败。'
  },
  RCN_REDUNDANT_NULLCHECK_WOULD_HAVE_BEEN_A_NPE: {
    name: '空检查之前已解引用',
    explain: '变量在判空之前已经被解引用过，后面的判空要么永远为假，要么说明前面本就该 NPE。',
    advice: '把判空前移到第一次解引用之前，删掉无效判空。',
    risk: '判空给人“已经防住”的错觉，真正的风险点在上游；空值会先在前面炸掉。'
  },
  NM_CLASS_NAMING_CONVENTION: {
    name: '类名不符合规范',
    explain: '类名以小写开头（如 commonCodeServiceImpl），与 Java 约定不一致。',
    advice: '改为大驼峰（CommonCodeServiceImpl），并同步引用与配置。',
    risk: '没有直接风险；影响按名反射/扫描（Spring 组件名、MapStruct 生成类）的可预期性。'
  },
  DM_STRING_TOSTRING: {
    name: '对 String 调用 toString',
    explain: '对已经是 String 的对象再调用 toString()，多一次无效调用。',
    advice: '直接使用该字符串变量。',
    risk: '没有直接风险；若变量其实不是 String（Object 或接口类型），会拿到意外的字符串。'
  },
  IP_PARAMETER_IS_DEAD_BUT_OVERWRITTEN: {
    name: '参数被覆盖前从未使用',
    explain: '传入的参数在方法开头就被赋了新值，原值从未使用。',
    advice: '删掉该参数或改名避免误解；确需默认值时在调用方决定。',
    risk: '调用方以为传入值会生效，实际被忽略，配置/入参“写了不生效”。'
  },
  UC_USELESS_VOID_METHOD: {
    name: '无效果的 void 方法',
    explain: '方法体只做局部计算，没有副作用也没有返回值，调用它等于什么都没发生。',
    advice: '删除，或补上缺失的副作用（写字段/发事件），并检查调用点是否漏了实现。',
    risk: '调用方以为触发了逻辑（清理缓存、刷新状态），实际没生效。'
  },
  DLS_DEAD_LOCAL_STORE_OF_NULL: {
    name: '把 null 赋给局部变量后未使用',
    explain: '局部变量被赋 null 后没有再读取，属于无效赋值（常见于“手动释放引用”的旧写法）。',
    advice: '删除该赋值，JVM 不需要手动置 null。',
    risk: '没有直接风险；容易让人误以为有资源释放语义。'
  }
};

/** SpotBugs 英文短描述不足时，按类别给出兜底中文解释 */
const SPOTBUGS_CATEGORY_ADVICE: Record<string, string> = {
  SECURITY:
    '按上面这条命中的写法收口输入：外部可控的值不参与拼接、不进 SQL/命令/路径、不写回页面；同一行数据来源确认受控时，可登记为「已确认不可控」。',
  CORRECTNESS: '按提示把条件分支、空值与类型处理补齐，避免运行期异常或结果错误。',
  MALICIOUS_CODE: '对外暴露的集合/数组改为不可变视图或防御性拷贝，避免被调用方改动内部状态。',
  BAD_PRACTICE: '按提示修正资源释放、异常处理或序列化契约。',
  PERFORMANCE: '按提示降低无谓开销（复用对象、避免循环拼接、string 转换 Locale）。',
  STYLE: '按提示清理死代码、统一命名；这类改动不影响行为，可批量处理。',
  I18N: '显式指定 Locale 与字符集，避免在非英文环境下得到不同结果。'
};

/** 未收录中文解释的规则兜底：说清“这类写法在什么条件下会出事”，不再让用户去问 AI */
const SPOTBUGS_CATEGORY_RISK: Record<string, string> = {
  SECURITY: '风险取决于这一行的数据来源是否外部可控；可控时可被构造输入利用，不可控则只是隐患。',
  CORRECTNESS: '可能造成运行期异常或结果错误，通常出现在边界数据上，表现为偶发失败。',
  MALICIOUS_CODE: '内部可变状态被外部修改后，问题会在别的类里出现，难以定位。',
  BAD_PRACTICE: '特定场景（异常、并发、序列化）下会出错，平时测不出来。',
  PERFORMANCE: '不直接造成故障，但会放大内存与 CPU 消耗，批量任务时明显。',
  STYLE: '不影响运行，只影响可读性与后续维护。',
  I18N: '在非英文环境或不同默认编码的机器上结果不同。'
};

/** 规则代码 → 中文说法：面板上给用户看名字，代码只做佐证 */
const RULE_LABEL: Record<string, string> = {
  SEC_PLAINTEXT_PASSWORD_PROPERTY: '配置里存明文口令',
  SEC_DATASOURCE_DISABLED_SSL: '数据库连接未启用 SSL',
  SEC_ACTUATOR_EXPOSE_ALL: 'Actuator 端点全部暴露',
  SEC_MANAGEMENT_PORT_SHARED: '管理端点与业务端口混用',
  SEC_HEALTH_SHOW_DETAILS: '健康检查暴露内部详情',
  SEC_DRUID_STATVIEW_DEFAULT_PASSWORD: 'Druid 监控用默认口令',
  SEC_MYBATIS_DOLLAR_SUBSTITUTION: 'MyBatis 用 ${} 拼接',
  SEC_DRUID_STATVIEW_ALLOW_EMPTY: 'Druid 监控允许空账号访问',
  SEC_DRUID_STATVIEW_RESET_ENABLED: 'Druid 监控允许重置数据源',
  SEC_SQL_LOG_DEBUG: 'DEBUG 日志打印 SQL 与参数',
  AST_UPLOAD_WITHOUT_VALIDATION: '文件上传未做校验',
  AST_SSRF_EXTERNAL_URL: '外部 URL 请求未限制（SSRF）',
  AST_UPLOAD_EXTENSION_UNCHECKED: '上传未限制扩展名',
  AST_SQL_STRING_CONCAT: 'SQL 字符串拼接',
  AST_ARBITRARY_FILE_READ: '路径可控导致任意文件读取',
  AST_PERMIT_ALL_SENSITIVE_PATH: '敏感路径 permitAll',
  AST_XSS_RESPONSE_WRITE: '响应直接写未转义内容',
  AST_UNSAFE_DESERIALIZATION: '不安全反序列化',
  AST_LOG_SENSITIVE_FIELD: '日志打印敏感字段'
};

export function ruleDisplayName(rule?: string): string {
  const key = String(rule ?? '');
  const hit = SPOTBUGS_ZH[key];
  if (hit && hit.name) return hit.name;
  return RULE_LABEL[key] ?? key;
}

/** 为 SpotBugs 问题补充中文字段 */
export function localizeSpotbugs(issue: Issue): Issue {
  const text = SPOTBUGS_ZH[issue.rule];
  const categoryZh = SPOTBUGS_CATEGORY_LABEL[issue.category || ''] || '静态缺陷';
  const name = text?.name || issue.rule;
  return {
    ...issue,
    title: name,
    zhSummary: text ? `${name}：${text.explain}` : `${categoryZh}：${issue.message}`,
    // 每条都要能回答“真实问题是什么、会造成什么”，不再是“复制给 AI 评估”
    risk: text?.risk || SPOTBUGS_CATEGORY_RISK[issue.category || ''] || '',
    advice: text?.advice || SPOTBUGS_CATEGORY_ADVICE[issue.category || ''] || '按命中行的上下文确认输入来源后修正。'
  };
}

/** 配置安全类规则的后果：说明里已有现象，这里补“会造成什么” */
const QCSEC_RISK: Record<string, string> = {
  SEC_ACTUATOR_EXPOSE_ALL:
    'actuator 的 env/heapdump 端点可直接导出配置、环境变量甚至内存快照，拿到数据库口令与云凭证，通常是攻击者第一步踩点目标。',
  SEC_DATASOURCE_DISABLED_SSL:
    '数据库流量明文传输，同网段可被嗅探或中间人篡改，账号口令与业务数据直接暴露。',
  SEC_DRUID_STATVIEW_ALLOW_EMPTY:
    'Druid 监控面板允许空账号访问，任何人打开页面即可看到 SQL、连接池与慢查询，等于把内部结构公开。',
  SEC_DRUID_STATVIEW_DEFAULT_PASSWORD:
    '内置默认口令是公开知识，面板可被直接登录，进而查看/重置数据源、执行 SQL。',
  SEC_DRUID_STATVIEW_RESET_ENABLED:
    '允许在监控面板重置数据源，攻击者登录后可主动让业务数据库断连，造成服务不可用。',
  SEC_HEALTH_SHOW_DETAILS:
    'health 详情会暴露数据库/中间件的连接状态与错误原因，为后续探测提供准确信息。',
  SEC_MANAGEMENT_PORT_SHARED:
    '管理端点与业务端口共用，等于把管理面暴露在对外的入口上，绕过网络隔离直接可达。',
  SEC_MYBATIS_DOLLAR_SUBSTITUTION:
    'MyBatis 的 ${} 是字符串直拼，外部输入进入后即为 SQL 注入，可读写任意表。',
  SEC_PLAINTEXT_PASSWORD_PROPERTY:
    '明文口令随代码仓库一起分发，任何能看代码或制品的人都能拿到生产凭证，属于一次性泄露。',
  SEC_SQL_LOG_DEBUG:
    'DEBUG 级别打印 SQL 与参数，日志里会出现身份证、手机号等敏感数据，并放大日志量与磁盘占用。'
};

/** AST 语义规则（qc-astgrep）的后果 */
const AST_RISK: Record<string, string> = {
  AST_ARBITRARY_FILE_READ: '构造 ../ 即可读取服务器任意文件（配置、密钥、/etc/passwd），是最直接的敏感信息泄露。',
  AST_LOG_SENSITIVE_FIELD: '敏感字段写进日志后，任何能看日志的人（含日志平台、外包运维）都能拿到，等同于数据泄露。',
  AST_PERMIT_ALL_SENSITIVE_PATH: 'permitAll 的路径没有鉴权，未登录即可访问，接口只要涉及数据读写就是越权。',
  AST_SQL_STRING_CONCAT: '外部输入拼进 SQL 后可改写查询条件、联合查询其它表，直接读写业务库。',
  AST_SSRF_EXTERNAL_URL: '服务端代攻击者发请求，可探测内网、读云元数据拿临时凭证，是横向渗透入口。',
  AST_UNSAFE_DESERIALIZATION: '开启多态反序列化后，构造的 JSON 可实例化任意类并触发其 setter，常见结果是远程代码执行。',
  AST_UPLOAD_EXTENSION_UNCHECKED: '上传类型未校验，可上传 jsp/脚本文件并访问执行，直接 getshell。',
  AST_UPLOAD_WITHOUT_VALIDATION: '文件内容与类型都不校验，可上传木马或超大文件，导致服务器被控制或磁盘打满。',
  AST_XSS_RESPONSE_WRITE: '未编码的内容写回响应，攻击者可注入脚本窃取会话、伪造操作。'
};

/** 按来源分发：读盘（可能是旧版本写的文案）或新扫描都走这里，保证同一条问题文案一致 */
export function localizeIssue(issue: Issue): Issue {
  switch (issue.source) {
    case 'spotbugs':
      return localizeSpotbugs(issue);
    case 'checkstyle':
      return localizeCheckstyle(issue);
    case 'gitleaks':
      return localizeGitleaks(issue);
    case 'qcsec': {
      const risk = QCSEC_RISK[issue.rule];
      // 这类扫描本身就用中文写 message，缺 zhSummary 时直接拿它当“问题说明”，不再让详情页空着
      const zhSummary = issue.zhSummary || issue.message;
      return { ...issue, zhSummary, ...(risk ? { risk: issue.risk || risk } : {}) };
    }
    case 'astgrep': {
      const risk = AST_RISK[issue.rule];
      const zhSummary = issue.zhSummary || issue.message;
      return { ...issue, zhSummary, ...(risk ? { risk: issue.risk || risk } : {}) };
    }
    case 'trivy': {
      const severityZh = SEVERITY_TEXT[issue.severity] || issue.severity;
      const fix = issue.fixedVersion ? `修复版本 ${issue.fixedVersion}` : '上游暂无修复版本';
      const cvss = issue.cvss ? `CVSS ${issue.cvss}，` : '';
      return {
        ...issue,
        risk: issue.risk || `${issue.packageName || '该依赖'} 存在已知${severityZh}漏洞（${cvss}${fix}）。未升级前这是线上可直接被利用的攻击面，公开 PoC 往往一两周内就出现。`
      };
    }
    case 'gitleaks': {
      return localizeGitleaks(issue);
    }
    default:
      return issue;
  }
}

/** Checkstyle 的英文消息做常见模式的中文替换，无法识别时回退到规则说明 */
function translateCheckstyleMessage(rule: string, message: string): string {
  const patterns: [RegExp, (match: RegExpExecArray) => string][] = [
    [/^Unused import - (.+)$/i, (m) => `未使用的导入：${m[1]}`],
    [/^Redundant import from the same package - (.+)$/i, (m) => `同包内的冗余导入：${m[1]}`],
    [/^Duplicate import - (.+)$/i, (m) => `重复导入：${m[1]}`],
    [/^Unused import(?:s)? - (.+)$/i, (m) => `未使用的导入：${m[1]}`],
    [/^'(.+)' should be declared prior to the '(.+)' modifier\.?$/i, (m) => `修饰符顺序不当：${m[1]} 应位于 ${m[2]} 之前`],
    [/^Empty statement\.?$/i, () => '存在多余的空语句（分号）'],
    [/^default should be last\.?$/i, () => 'default 分支应放在最后']
  ];
  for (const [pattern, format] of patterns) {
    const match = pattern.exec(message);
    if (match) {
      return format(match);
    }
  }
  return CHECKSTYLE_ZH[rule]?.explain || message;
}

/** 为 Checkstyle 问题补充中文字段 */
export function localizeCheckstyle(issue: Issue): Issue {
  const text = CHECKSTYLE_ZH[issue.rule];
  const detail = translateCheckstyleMessage(issue.rule, issue.message);
  return {
    ...issue,
    title: text?.name || issue.rule,
    zhSummary: `${text?.name || issue.rule}：${detail}`,
    advice: text?.advice || '按该规则的说明改这一行写法；不改变行为的调整可批量处理，涉及语义的逐条确认。',
    risk: text?.risk || '属于代码规范/可读性问题，不影响运行结果；仅当它与安全或并发相关时才需要优先处理。'
  };
}

/** 为 Gitleaks 问题补充中文字段 */
export function localizeGitleaks(issue: Issue): Issue {
  const text = GITLEAKS_ZH[issue.rule] || fallbackGitleaks(issue.rule);
  return {
    ...issue,
    title: text.name,
    zhSummary: `${text.name}：${text.explain}`,
    advice: text.advice,
    risk:
      issue.risk ||
      '凭证进入代码库就等同于公开：任何能读仓库或制品的人都能以该身份访问对应系统；这类令牌通常长期有效，删掉提交记录也不代表已失效。'
  };
}
