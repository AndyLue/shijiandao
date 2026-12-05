#!/usr/bin/env python3
"""给 xiaoweige / hideinbush 补一批实践链演示数据（幂等：已有 seed_act_ 则不再插入）。"""
import os
import sqlite3
import hashlib
import json
import sys
from datetime import datetime, timedelta, timezone

DB = os.environ.get('SJ_DB', 'apps/api/data/app.db')
TZ = timezone(timedelta(hours=8))


def iso(dt):
    return dt.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.') + f'{dt.microsecond // 1000:03d}Z'


def h(*parts):
    return hashlib.sha256('|'.join(parts).encode()).hexdigest()


con = sqlite3.connect(DB, timeout=20)
con.row_factory = sqlite3.Row
cur = con.cursor()

if cur.execute("select count(*) from activities where id like 'seed_act_%'").fetchone()[0]:
    print('seed already present, skip')
    sys.exit(0)

owners = {}
for key, like in (('xw', 'xiaoweige%'), ('hb', 'hideinbush%')):
    row = cur.execute('select id, handle, nickname from users where handle like ?', (like,)).fetchone()
    if not row:
        print('missing user', like)
        sys.exit(1)
    owners[key] = dict(row)

neighbors = [
    ('seed_u_amu', 'amu.seed.xjdao.net', '阿木'),
    ('seed_u_aqing', 'aqing.seed.xjdao.net', '阿青'),
    ('seed_u_laowang', 'laowang.seed.xjdao.net', '老王'),
    ('seed_u_ahua', 'ahua.seed.xjdao.net', '阿花'),
    ('seed_u_xiaoyang', 'xiaoyang.seed.xjdao.net', '小杨'),
    ('seed_u_apeng', 'apeng.seed.xjdao.net', '阿鹏'),
    ('seed_u_axia', 'axia.seed.xjdao.net', '阿霞'),
    ('seed_u_along', 'along.seed.xjdao.net', '阿龙'),
]
now = datetime.now(timezone.utc)
for uid, handle, nick in neighbors:
    cur.execute('insert or ignore into users (id,handle,nickname,area,bio,skills_json,slots_json,created_at) values (?,?,?,?,?,?,?,?)',
                (uid, handle, nick, '大理', '在大理生活，愿意搭把手。', '[]', '[]', iso(now - timedelta(days=200))))

people = [owners['xw']['id'], owners['hb']['id']] + [n[0] for n in neighbors]
nick = {owners['xw']['id']: '小伟哥', owners['hb']['id']: 'hideinbush'}
nick.update({n[0]: n[2] for n in neighbors})

activities = [
    ('苍山捡菌子', '苍山感通寺后山', '雨后上山，认一认能吃的菌子，顺手把垃圾带下山。'),
    ('洱海生态廊道骑行', '洱海生态廊道', '从才村骑到喜洲，慢骑，沿途看水鸟。'),
    ('古城夜市摆摊', '大理古城人民路', '把家里多做的手工和旧书摆出来，和邻居换点东西。'),
    ('才村修水渠', '才村', '田边水渠堵了，大家一起清淤、补漏。'),
    ('白族扎染体验', '周城', '跟阿婆学扎花，染一块自己的布。'),
    ('手冲咖啡入门', '古城天空咖啡', '磨豆、水温、注水，各自动手冲一杯。'),
    ('北门菜市场代买', '北门菜市场', '帮行动不便的邻居带菜，按单子买齐。'),
    ('帮阿婆修屋顶', '龙龛村', '雨季前检查瓦片，补好漏的地方。'),
    ('有机菜园除草', '银桥菜园', '半天除草，顺便收一筐菜。'),
    ('环海路捡垃圾', '环海路', '沿着海边捡塑料瓶和废网，装袋带走。'),
    ('手工造纸', '喜洲', '泡料、抄纸、晾晒，做几张粗纸。'),
    ('木工榫卯小凳', '才村木工房', '不用钉子，做一张能坐的小凳。'),
    ('苍山徒步看日出', '苍山', '天没亮出发，到山脊看日出，原路下撤。'),
    ('古城扫街摄影', '大理古城', '走街串巷拍人，晚上一起挑片。'),
    ('社区读书会', '古城社区书房', '每人带一本书，聊半小时，换书带走。'),
    ('端午包粽子', '才村', '泡米、洗叶、包粽子，煮好分给邻居。'),
    ('火把节巡游', '大理古城', '扎火把、巡游，结束后一起清理街道。'),
    ('白族三弦排练', '喜洲', '跟老艺人学一段三弦，晚上在院子里合奏。'),
    ('修自行车', '北门车铺', '补胎、调刹车，把几辆旧车修到能骑。'),
    ('漆器打磨', '下关', '给旧漆器打磨、上蜡，恢复光泽。'),
    ('喜洲稻田收割', '喜洲', '割稻、打谷、装袋，忙完在田埂吃饭。'),
    ('海舌公园观鸟', '海舌公园', '带望远镜认水鸟，记录种类和数量。'),
    ('古城墙下画画', '大理古城墙', '支起画板写生，路过的人也能画两笔。'),
    ('做一顿长街宴', '才村', '各家出一道菜，摆成长桌，一起吃。'),
    ('帮邻居搬家具', '龙龛村', '搬柜子、抬床，把新租的院子收拾出来。'),
    ('洱海边看星星', '洱海边', '带毯子和热茶，认星座，聊到很晚。'),
]

start0 = datetime(2026, 5, 13, 10, 0, tzinfo=TZ)
record_count = 0
records_by_user = {owners['xw']['id']: 0, owners['hb']['id']: 0}

for i, (title, place, desc) in enumerate(activities):
    act_id = f'seed_act_{i + 1:02d}'
    start = start0 + timedelta(days=7 * i, hours=(i % 5) * 2)
    end = start + timedelta(hours=3, minutes=30)
    organizer = people[(i * 3) % len(people)]
    # 保证两账号都在活动里，且组织者和参与者不重复
    participants = [p for p in people if p != organizer]
    participants = participants[: 2 + (i % 4)]
    for key in ('xw', 'hb'):
        uid = owners[key]['id']
        if uid != organizer and uid not in participants:
            participants.append(uid)
    participants = participants[:8]
    cur.execute('insert into activities (id,organizer_id,title,description,start_at,end_at,location,created_at,photos_json) values (?,?,?,?,?,?,?,?,?)',
                (act_id, organizer, title, desc, iso(start), iso(end), place, iso(start - timedelta(days=4)), '[]'))
    for uid in participants:
        cur.execute('insert into activity_registrations (id,activity_id,user_id,created_at,confirmed_at,record_id) values (?,?,?,?,?,null)',
                    (f'{act_id}_reg_{uid}', act_id, uid, iso(start - timedelta(days=3)), iso(start - timedelta(days=1))))
    # 给两个主账号各写一条参与记录
    for key in ('xw', 'hb'):
        uid = owners[key]['id']
        if uid not in participants:
            continue
        others = [nick[p] for p in participants if p != uid][:3]
        note = f'{title}，和{"、".join(others)}一起，从准备到收尾都搭了手。'
        rec_id = f'seed_rec_act_{i + 1:02d}_{key}'
        created = end + timedelta(hours=1)
        cur.execute('insert into records (id,user_id,note,photos_json,place,tags_json,hash,ref_type,ref_id,title,role,source,created_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    (rec_id, uid, note, '[]', place, '[]', h(rec_id, note, iso(created)), 'activity', act_id, title, 'participant', 'activity', iso(created)))
        cur.execute('update activity_registrations set record_id=? where activity_id=? and user_id=?', (rec_id, act_id, uid))
        record_count += 1
        records_by_user[uid] += 1

manual_xw = [
    ('帮阿木修好了院门，顺手把门轴上了油。', 'seed_u_amu', '大理古城'),
    ('替阿青看了一天猫，添水添粮，晚上陪它玩了一会儿。', 'seed_u_aqing', '才村'),
    ('和老王去下关进货，回来路上把车斗里的菜分了两家。', 'seed_u_laowang', '下关'),
    ('带阿花去山上认草药，采了一点薄荷和紫苏。', 'seed_u_ahua', '苍山'),
    ('帮小杨把画架和颜料搬进新租的院子。', 'seed_u_xiaoyang', '龙龛村'),
    ('陪阿鹏跑了一趟医院，排队、取药，来回半天。', 'seed_u_apeng', '大理市第一人民医院'),
    ('和阿霞换工插秧，她家的田插完，明年来帮我。', 'seed_u_axia', '银桥'),
    ('把实践链的账和 hideinbush 对了一遍，记清楚每一笔。', None, '古城社区书房'),
]
manual_hb = [
    ('帮阿木把院里的水管接好，试了水压。', 'seed_u_amu', '大理古城'),
    ('给阿青的客栈修了两把椅子，榫头重新紧过。', 'seed_u_aqing', '才村'),
    ('陪老王去北门卖菜，收摊后一起吃了碗饵丝。', 'seed_u_laowang', '北门菜市场'),
    ('帮阿花照看了一下午孩子，带去海边捡石头。', 'seed_u_ahua', '洱海边'),
    ('和小杨一起把社区书房的旧书编了号。', 'seed_u_xiaoyang', '古城社区书房'),
    ('帮阿鹏修好了漏雨的偏房，换了三片瓦。', 'seed_u_apeng', '龙龛村'),
    ('跟阿霞学做乳扇，做坏了两张，第三张成了。', 'seed_u_axia', '喜洲'),
    ('和小伟哥把这一季的活动照片整理归档。', None, '古城天空咖啡'),
]

base = datetime(2026, 4, 8, 15, 0, tzinfo=TZ)
for idx, (note, cp, place) in enumerate(manual_xw):
    rec_id = f'seed_rec_manual_xw_{idx + 1:02d}'
    created = base + timedelta(days=11 * idx, hours=idx % 6)
    cp_id = cp or owners['hb']['id']
    cur.execute('insert into records (id,user_id,note,photos_json,place,tags_json,hash,counterparty_id,source,created_at) values (?,?,?,?,?,?,?,?,?,?)',
                (rec_id, owners['xw']['id'], note, '[]', place, '[]', h(rec_id, note, iso(created)), cp_id, 'user', iso(created)))
    record_count += 1
    records_by_user[owners['xw']['id']] += 1

for idx, (note, cp, place) in enumerate(manual_hb):
    rec_id = f'seed_rec_manual_hb_{idx + 1:02d}'
    created = base + timedelta(days=11 * idx, hours=3 + idx % 6)
    cp_id = cp or owners['xw']['id']
    cur.execute('insert into records (id,user_id,note,photos_json,place,tags_json,hash,counterparty_id,source,created_at) values (?,?,?,?,?,?,?,?,?,?)',
                (rec_id, owners['hb']['id'], note, '[]', place, '[]', h(rec_id, note, iso(created)), cp_id, 'user', iso(created)))
    record_count += 1
    records_by_user[owners['hb']['id']] += 1

con.commit()
print('activities', len(activities), 'records', record_count, 'per_user', {nick.get(k, k): v for k, v in records_by_user.items()})
print('total records for two accounts', cur.execute('select count(*) from records where user_id in (?,?)', (owners['xw']['id'], owners['hb']['id'])).fetchone()[0])
con.close()
