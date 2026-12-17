#!/usr/bin/env python3
"""Собирает команду «LAB-Health» для приложения «Команды» на iPhone.

Команда читает из «Здоровья» шаги, КБЖУ, вес и сон за последние дни и отправляет
их в CRM (функция health_ingest, миграция 14). Личный код клиент вставляет при установке.

  python3 scripts/health-shortcut.py            → public/LAB-Health.shortcut
  python3 scripts/health-shortcut.py --url http://127.0.0.1:4020 --key test --out /tmp/x.shortcut

Подпись делает macOS (shortcuts sign), без неё iPhone файл не откроет.
Адрес и публичный ключ Supabase берутся из .env — те же, что и так лежат в коде сайта.
"""
import argparse, os, plistlib, shutil, subprocess, tempfile, uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DAYS = 3  # плюс сегодня; сервер записывает только три последних, полных дня


def env(name):
    for line in open(os.path.join(ROOT, '.env'), encoding='utf-8'):
        if line.startswith(name + '='):
            return line.split('=', 1)[1].strip().strip('"\'')
    raise SystemExit(f'Нет {name} в .env')


DATE = [{'Type': 'WFDateFormatVariableAggrandizement', 'WFDateFormatStyle': 'Custom', 'WFDateFormat': 'yyyy-MM-dd HH:mm:ss'}]


def prop(name):
    return {'Type': 'WFPropertyVariableAggrandizement', 'PropertyName': name}


def out(action, name, agg=None):
    v = {'Type': 'ActionOutput', 'OutputUUID': action, 'OutputName': name}
    return {**v, 'Aggrandizements': agg} if agg else v


def text(*parts):
    s, ranges = '', {}
    for p in parts:
        if isinstance(p, dict):
            ranges[f'{{{len(s)}, 1}}'] = p
            s += '￼'
        else:
            s += p
    return {'Value': {'string': s, 'attachmentsByRange': ranges}, 'WFSerializationType': 'WFTextTokenString'}


def fields(d):
    return {'Value': {'WFDictionaryFieldValueItems': [{'WFItemType': 0, 'WFKey': text(k), 'WFValue': v} for k, v in d.items()]},
            'WFSerializationType': 'WFDictionaryFieldValue'}


def act(kind, uid=None, **params):
    if uid:
        params['UUID'] = uid
    return {'WFWorkflowActionIdentifier': 'is.workflow.actions.' + kind, 'WFWorkflowActionParameters': params}


def find(uid, kind, by_day=False, days=DAYS, **extra):
    rules = [
        {'Bounded': True, 'Operator': 4, 'Property': 'Type', 'Removable': False,
         'Values': {'Enumeration': {'Value': kind, 'WFSerializationType': 'WFStringSubstitutableState'}}},
        {'Bounded': True, 'Operator': 1001, 'Property': 'Start Date', 'Removable': False,
         'Values': {'Number': str(days), 'Unit': 16}},
    ]
    if by_day:
        extra.update(WFHKSampleFilteringGroupBy='Day', WFHKSampleFilteringFillMissing=False)
    return act('filter.health.quantity', uid, WFContentItemFilter={
        'Value': {'WFActionParameterFilterPrefix': 1, 'WFActionParameterFilterTemplates': rules, 'WFContentPredicateBoundedDate': True},
        'WFSerializationType': 'WFContentPredicateTableTemplate'}, **extra)


# iPhone не даёт команде отправить больше сотни записей «Здоровья» за раз (проверено: 124 — уже отказ).
# Поэтому шаги и еду берём суммой за день, а сон (десятки фаз за ночь) шлём отдельно и последним:
# если с ним что-то не так, остальное уже сохранено.
# Сумма складывает шаги часов и телефона: владельцы часов один раз выбирают источник (шаг в инструкции кабинета).
# Подставить источник переменной нельзя: «Команды» не поддерживают переменную в этом фильтре.
DAILY = [('steps', 'Steps', True), ('kcal', 'Dietary Calories', True), ('protein', 'Protein', True), ('fat', 'Total Fat', True),
         ('carbs', 'Carbohydrates', True), ('weight', 'Weight', False)]
LAST_90 = {'WFContentItemSortProperty': 'Start Date', 'WFContentItemSortOrder': 'Latest First',
           'WFContentItemLimitEnabled': True, 'WFContentItemLimitNumber': 90}


def attach(v):
    return {'Value': v, 'WFSerializationType': 'WFTextTokenAttachment'}


def block(name, u):
    h = lambda p, date=False: out(u, 'Health Samples', [prop(p)] + (DATE if date else []))
    cols = [h('Start Date', True), h('End Date', True), h('Value')] if name == 'sleep' else [h('Start Date', True), h('Value'), h('Unit')]
    return [f'\n#{name}\n', cols[0], '\n=\n', cols[1], '\n=\n', cols[2]]


def build(url, key):
    uid = lambda: str(uuid.uuid4()).upper()
    code, daily, resp, msg, night, sleep = (uid() for _ in range(6))
    now = ['#now\n', {'Type': 'CurrentDate', 'Aggrandizements': DATE}]

    def send(body, u=None):
        return act('downloadurl', u, WFURL=url.rstrip('/') + '/rest/v1/rpc/health_ingest', WFHTTPMethod='POST', ShowHeaders=True,
                   WFHTTPHeaders=fields({'apikey': text(key)}), WFHTTPBodyType='JSON',
                   WFJSONValues=fields({'p_code': text(out(code, 'Text')), 'p_data': text(out(body, 'Text'))}))

    actions, parts = [act('gettext', code, WFTextActionText='')], list(now)
    for name, kind, by_day in DAILY:
        u = uid()
        actions.append(find(u, kind, by_day))
        parts += block(name, u)
    actions += [
        act('gettext', daily, WFTextActionText=text(*parts)),
        send(daily, resp),
        act('getvalueforkey', msg, WFDictionaryKey='message', WFInput=attach(out(resp, 'Contents of URL'))),
        act('notification', WFNotificationActionTitle='LAB Здоровье', WFNotificationActionBody=text(out(msg, 'Dictionary Value')), WFNotificationActionSound=False),
        find(night, 'Sleep', days=2, **LAST_90),
        act('gettext', sleep, WFTextActionText=text(*now, *block('sleep', night))),
        send(sleep),
        act('nothing'),  # иначе при запуске по ссылке iPhone спрашивает, можно ли вывести результат
    ]
    return {
        'WFWorkflowActions': actions, 'WFWorkflowName': 'LAB-Health',
        'WFWorkflowImportQuestions': [{'ActionIndex': 0, 'Category': 'Parameter', 'ParameterKey': 'WFTextActionText', 'DefaultValue': '',
                                       'Text': 'Вставьте личный код из кабинета (Здоровье → Получить код)'}],
        'WFWorkflowIcon': {'WFWorkflowIconStartColor': 4251333119, 'WFWorkflowIconGlyphNumber': 61699},
        'WFWorkflowClientVersion': '2605.0.5', 'WFWorkflowMinimumClientVersion': 900, 'WFWorkflowMinimumClientVersionString': '900',
        'WFWorkflowTypes': [], 'WFWorkflowInputContentItemClasses': [], 'WFWorkflowOutputContentItemClasses': [],
        'WFWorkflowHasOutputFallback': False, 'WFWorkflowHasShortcutInputVariables': False, 'WFQuickActionSurfaces': [],
    }


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--url'); p.add_argument('--key')
    p.add_argument('--out', default=os.path.join(ROOT, 'public', 'LAB-Health.shortcut'))
    a = p.parse_args()
    with tempfile.TemporaryDirectory() as d:
        raw = os.path.join(d, 'LAB-Health.shortcut')
        with open(raw, 'wb') as f:
            plistlib.dump(build(a.url or env('REACT_APP_SUPABASE_URL'), a.key or env('REACT_APP_SUPABASE_ANON_KEY')), f, fmt=plistlib.FMT_BINARY)
        # Подпись в macOS иногда срывается без причины — повторяем
        signed = os.path.join(d, 'signed.shortcut')
        for _ in range(5):
            if subprocess.run(['shortcuts', 'sign', '--mode', 'anyone', '--input', raw, '--output', signed]).returncode == 0:
                break
        else:
            raise SystemExit('macOS не подписала команду. Запустите ещё раз')
        if os.path.exists(a.out):
            os.remove(a.out)  # иначе на Mac останется прежний регистр букв в имени, а серверу он важен
        shutil.copyfile(signed, a.out)
    print('Готово:', a.out)
