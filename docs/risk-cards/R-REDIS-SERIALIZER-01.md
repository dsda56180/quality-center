# R-REDIS-SERIALIZER-01 · Redis 序列化器切换风险卡

> 状态：**P0 / accepted（方案 A：暂不切换）**，2026-11-30 由项目负责人确认，到期 **2027-02-28** 复评。
> 原序列化器改动未上线、不得提交上线；接受的是“暂不切换”，不是“已修复”。未完成本卡的 B/C 方案或到期复评前，最终报告仍不得标记“已修复”。

## 1. 实际改了什么

| 项 | 旧 | 新 |
| --- | --- | --- |
| 值序列化器 | `FastJson2JsonRedisSerializer` | `GenericJackson2JsonRedisSerializer` |
| 哈希值序列化器 | `FastJson2JsonRedisSerializer` | `GenericJackson2JsonRedisSerializer` |
| 类型标记 | 旧 fastjson `@type` | Jackson `@class` |
| 部分写入 | `JSON.toJSONString(...)` | `JsonUtils.toJson(...)` |

相关文件（验证项目工作区，尚未提交）：

- `src/main/java/com/dongxin/standard/common/config/RedisConfig.java`
- `src/main/java/com/dongxin/standard/common/config/FastJson2JsonRedisSerializer.java`（删除）
- `src/main/java/com/dongxin/standard/common/config/CacheUpdateRunner.java`
- `src/main/java/com/dongxin/standard/.../MonitoringServiceImpl.java`
- `src/main/java/com/dongxin/standard/.../AlarmScreenServiceImpl.java`
- `pom.xml`

## 2. 实测证据（Spring Data Redis 2.7.18）

用真实依赖跑 `SerializerProbe`，结果如下：

| 输入 | 结果 |
| --- | --- |
| 旧 raw JSON：`{"dsn":"x","id":1}` | `SerializationException: missing type id property '@class'` |
| 旧 raw string：`sess-123` | `JsonParseException: Unrecognized token 'sess'` |
| 新 quoted JSON：`"{\"dsn\":\"x\"}"` | 正常读为 `String` |

结论：**旧格式对象和裸字符串都读不了**。AI 之前说的“存量非字符串缓存对象不兼容”不准确；裸字符串同样不兼容。

## 3. 影响面

- `AlarmRedisConstant` 被引用 **32 个 key 常量**；`redisTemplate.opsFor...` 共 **116 处**。
- 旧 AI 提示只点名 2 个 key，远不足以评估影响。

### 3.1 key 清单

| 常量 | 实际 key / 前缀 | 类型 | 主要用途 | 清空/不兼容后果 |
| --- | --- | --- | --- | --- |
| `BASE_KEY` | `sms:` | 前缀 | 所有 key 的公共前缀 | 不单独清理 |
| `GAS_REDIS_TIME` | `sms:gas:warning:time` | Hash | 气体预警时间记录 | 预警时间判断失真 |
| `GAS_REDIS_PUSHED_RECORD` | `sms:gas:warning:push:wx` | Hash | 微信推送记录 | 可能重复推送 |
| `GAS_REDIS_PUSHED_RECORD_TTL` | `sms:gas:warning:push:wx:ttl` | 普通 | 推送记录 TTL | 推送去重窗口失效 |
| `GAS_ALARM_WECHAT_PUSH_LOCK` | `sms:alarm:wechat:push:lock` | 锁前缀 | 微信推送分布式锁 | 锁残留会阻塞推送 |
| `GAS_REDIS_MAX_VALUE` | `sms:gas:warning:peak:value` | Hash | 气体预警峰值 | 峰值展示/判断失真 |
| `GAS_ALARM_SCREEN` | `sms:gas:warning:screen:fault` | Hash | 气体大屏故障列表 | 大屏丢当前故障 |
| `GAS_ALARM_SCREEN_PENDING` | `sms:gas:warning:screen:pending` | Hash | 3 秒内恢复不上屏 | 待确认告警丢失 |
| `GAS_ALARM_WECHAT_PENDING` | `sms:gas:warning:wechat:pending` | Hash | 3 秒内恢复不推送 | 待确认推送丢失 |
| `GAS_REDIS_DSN_TYPE` | `sms:gas:warning:screen:fault:type` | Hash | 故障类型 | 大屏类型判断失真 |
| `ALARM_SCEEN_SESSION_HASH` | `sms:alarmSceen:session` | Hash | 大屏在线会话 | 会话定位失败，初始化消息误发 |
| `LEGACY_ALARM_SCEEN_SESSION_HASH` | `alarmSceen:session` | Hash | 上线迁移兼容旧 key | 旧会话读不到，迁移期断连 |
| `ALARM_SCEEN_USER_SESSION_SET_PREFIX` | `sms:alarmSceen:userSessions:` | Set 前缀 | 用户会话索引 | 多会话定位失败 |
| `LIST_MONITORING_REDIS` | `sms:monitoring:list` | Hash | 监控列表 | 列表为空/重建，`CacheUpdateRunner` 会重灌 |
| `GAS_SAFETY_SCREEN_POINT_STATE` | `sms:gas:safety-screen:point-state` | Hash | 气体安全大屏点位状态 | 点位状态丢失 |
| `GAS_SAFETY_SCREEN_PENDING` | `sms:gas:safety-screen:pending` | Hash | 气体安全大屏待确认 | 待确认告警丢失 |
| `DR_SMS_ALARM_RECORD_SYN` | `sms:alarm:record:sync` | 普通 | 短信报警记录同步 | 同步进度/状态丢失 |
| `SMS_KAFKA_ALARM_PREFIX` | `sms:kafka:alarm:` | 前缀 | Kafka 异常记录 | 异常记录定位失败 |
| `GAS_ALARM_LOG` | `sms:gas:alarm:unrecovered` | Hash | 未恢复告警 | **清空可能让持续告警走“首次报警”重复入库** |
| `GAS_ALARM_LOG_PENDING` | `sms:gas:alarm:log:pending` | Hash | 规定时间内恢复不入库 | 待确认记录丢失 |
| `DR_SMS_ALARM_SCREEN_SYN` | `sms:alarm:screen:sync` | 普通 | 大屏告警处理锁 | 锁残留阻塞处理 |
| `FURNACE_SYNC_BASE` | `sms:furnace:sync:` | 前缀 | 电炉同步基础 | 不单独清理 |
| `FURNACE_SYNC_LAST_ID` | `sms:furnace:sync:last_id:` | 前缀 | 同步最后 ID | 同步重复/漏读 |
| `FURNACE_SYNC_COMPLETED` | `sms:furnace:sync:completed:` | 前缀 | 表读取完成标记 | 重复同步 |
| `FURNACE_SYNC_LOCK` | `sms:furnace:sync:lock:` | 锁前缀 | 同步分布式锁 | 锁残留阻塞同步 |
| `FURNACE_SYNC_TOTAL` | `sms:furnace:sync:total:` | 前缀 | 同步记录总数 | 进度统计失真 |
| `LIST_DEVICE_MONITORING_REDIS` | `sms:device:monitoring:list` | Hash | 设备监测列表 | 列表为空/重建 |
| `DEVICE_MONITORING_VERSION` | `sms:device:monitoring:version` | 普通 | 配置版本号 | 消费端不刷新 |
| `DEVICE_PENDING_SCREEN_LOCK` | `sms:lock:device:screen:pending` | 锁 | 设备大屏待确认锁 | 锁残留 |
| `DEVICE_PENDING_LOG_LOCK` | `sms:lock:device:log:pending` | 锁 | 设备记录待确认锁 | 锁残留 |
| `DEVICE_ALARM_SCREEN` | `sms:device:alarm:screen` | Hash | 设备告警大屏 | 大屏丢当前告警 |
| `DEVICE_ALARM_SCREEN_PENDING` | `sms:device:alarm:screen:pending` | Hash | 3 秒内恢复不上屏 | 待确认告警丢失 |
| `DEVICE_ALARM_LOG_PENDING` | `sms:device:alarm:log:pending` | Hash | 规定时间内恢复不入库 | 待确认记录丢失 |
| `DEVICE_ALARM_SCREEN_SESSION_HASH` | `sms:deviceAlarmScreen:session` | Hash | 设备大屏在线会话 | 会话定位失败 |
| `DEVICE_ALARM_SCREEN_USER_SESSION_SET_PREFIX` | `sms:deviceAlarmScreen:userSessions:` | Set 前缀 | 设备用户会话索引 | 多会话定位失败 |
| `DEVICE_ALARM_LOCK` | `sms:device:alarm:lock:` | 锁前缀 | 设备报警处理锁 | 锁残留 |
| `ALARM_SCREEN_STATUS` | `sms:gas:alarm:screen:status` | 普通 | 大屏状态 | 状态丢失 |

> 说明：表里是 `AlarmRedisConstant` 的完整常量清单；“32 个 key 常量被引用”指实际被代码引用的常量，前缀/锁/TTL 常量单列。`CacheUpdateRunner` 当前只清 `sms:monitoring:list*`，其余 key 未处理。

## 4. 不处理的失败表现

- 大屏初始化/刷新时读旧 hash 值抛 `SerializationException`，页面空白或只显示部分数据。
- 告警读写、待确认队列、微信推送去重读旧值失败；可能重复推送、重复入库或丢待确认记录。
- 会话 hash 读不到，WebSocket 会话定位失败，初始化消息误发。
- 清理 `GAS_ALARM_LOG` 会让持续告警被当成“首次报警”，造成重复入库。

## 5. A/B/C 方案

| 方案 | 做法 | 适用条件 | 风险/代价 |
| --- | --- | --- | --- |
| A. 暂不切换 | 保留 fastjson，单独处理 CVE 或登记接受 | 无停机窗口、Redis 共用、无法确认 key 清单 | CVE 仍在，需登记接受；不是“修好” |
| B. 停机全量清缓存 | 停所有实例 → 精确清理受影响 key → 启动 → `CacheUpdateRunner` 重灌 → 大屏重连 → 验证 | Redis 仅本服务使用、缓存可丢、可停机 | 待确认告警可能丢失；持续告警可能重复入库；会话中断 |
| C. 双读兼容 | 自定义序列化器兼容旧 fastjson / 新 Jackson，验证后再切 | 不能停机、Redis 共用、需平滑迁移 | 实现复杂，需要额外测试与灰度 |

**当前推荐**：优先 C（双读兼容）；没有 C 代码且没有停机窗口时选 A，保持现状。**不得直接按当前改动上线**。

## 6. 回滚边界

- 代码回滚只能恢复“用旧序列化器读写”，**不能恢复已经被清掉的缓存**。
- 清缓存后回滚，旧代码同样读不到新格式值；必须重新灌缓存。
- 混部（部分实例新、部分旧）会同时写两种格式，必须禁止，除非已完成 C 双读兼容。

## 7. 上线前/后验证

上线前：

1. `SerializerProbe` 用旧 raw JSON、旧 raw string、新 quoted JSON 三种样本回归。
2. 确认 Redis 是否与其他服务共用；禁止 `FLUSHDB`。
3. 确认维护窗口、是否允许混部、待确认告警能否丢。
4. 选定 A/B/C 并完成用户签字。

上线后：

1. 大屏初始化、刷新、断线重连正常。
2. 告警读写、待确认队列、微信推送冒烟通过。
3. 日志无 `SerializationException` / `Unrecognized token`。
4. 观察 `GAS_ALARM_LOG` 是否出现持续告警重复入库。
5. 记录清理了哪些 key、为什么、谁执行、结果。

## 8. 接受记录

- 当前 `acceptance.status = accepted`（方案 A，暂不切换）。签字人 `daisd`，接受时间 `2026-11-30T05:35:00Z`，到期 `2027-02-28`。
- 缓解措施：保留 `FastJson2JsonRedisSerializer` 现状，不回滚已存在的本地改动也不上线；禁止新旧实例混部；发布窗口不清 Redis 缓存；告警/大屏日志持续监控 `SerializationException` 与 `Unrecognized token`；CVE 仍在 Trivy 计数，不因接受而降级。
- 到期前必须复评：优先补 C（双读兼容）代码与探针回归；若无 C 且无停机窗口，重新确认 A 续期（续期同样要签字人/时间/到期）。
- 验证项目记录：`D:\Idea_workspace\nfdh-sms-backend-qcverify-20261125-v3\.quality-center\accepted-risks.json`。

```json
{
  "schemaVersion": "1",
  "updatedAt": "2026-11-30T05:35:00Z",
  "risks": [
    {
      "riskId": "R-REDIS-SERIALIZER-01",
      "level": "P0",
      "title": "Redis 序列化器切换（FastJson2 → GenericJackson2）",
      "change": "值/哈希值序列化器由 FastJson2 改为 Jackson；改动只在本机工作区，未上线",
      "evidence": ["SerializerProbe 旧 JSON/旧字符串均读失败"],
      "impact": ["大屏读旧 hash 抛异常", "待确认队列与推送去重失败"],
      "failureMode": "旧格式对象与裸字符串都不兼容；混部会同时写两种格式",
      "options": ["A 暂不切换", "B 停机清缓存", "C 双读兼容"],
      "recommended": "A 暂不切换，到期前复评 B/C",
      "rollback": "回滚不能恢复已清缓存；禁止混部",
      "verification": ["SerializerProbe 三样本回归", "日志无反序列化异常"],
      "acceptance": {
        "status": "accepted",
        "acceptedBy": "daisd",
        "acceptedAt": "2026-11-30T05:35:00Z",
        "mitigation": "保留 FastJson2，不上线、不混部、不清缓存；监控反序列化异常",
        "verification": "未上线，无运行时验证；保持现有行为",
        "expiresAt": "2027-02-28"
      }
    }
  ]
}
```

未写入接受记录前，`quality_finalize` 必须返回 `status=blocked`，不得显示“构建成功，可上线”。
