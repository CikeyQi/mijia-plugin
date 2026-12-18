import plugin from '../../../lib/plugins/plugin.js'
import CoreApi from '../components/CoreApi.js'
import Adapter from '../components/Adapter.js'
import Config from '../components/Config.js'

// 临时存储数据
var listen = []
var timeout = []

export class DevAtt extends plugin {
  constructor() {
    super({
      name: 'devices',
      dsc: '设备控制',
      event: 'message',
      priority: 5000,
      rule: [
        {
          reg: '^#?米家(.*)状态$',
          fnc: 'devAtt_get'
        },
        {
          reg: '^#?米家控制(.*)$',
          fnc: 'devAtt_set'
        },
        {
          reg: '^#?结束控制$',
          fnc: 'cancel'
        },
        {
          /** 命令正则匹配 */
          reg: '',
          /** 执行方法 */
          fnc: 'listen',
          /** 关闭日志 */
          log: false
        }]
    })
  }

  async devAtt_get(e) {
    const { allow_others_view } = await Config.getConfig();

    if (e.at && !allow_others_view) {
      return e.reply('主人关闭了查看权限，你不允许操作他人的设备');
    }

    const authorize = await CoreApi.getAuthorize(e.at && allow_others_view ? e.at : e.user_id);

    if (!authorize) {
      return e.reply('请先使用 #米家扫码登录 绑定米家账号');
    }
    const devices = await CoreApi.getDevices(authorize)
    if (!devices) {
      return e.reply('获取设备列表失败')
    }

    let devName = e.msg.match(this.rule[0].reg)[1]

    let model = null
    let did = null
    devices.result.list.forEach((item) => {
      if (item.name == devName) {
        model = item.model
        did = item.did
      }
    })

    if (!model) {
      e.reply('未找到设备：' + devName + '请使用命令 [#米家设备] 查看设备列表')
      return true
    }

    // 在适配器文件中查找是否有该设备的适配器
    const adapter = await Adapter.getAdapter(model)
    if (!adapter) {
      e.reply('暂不支持该设备，请将型号为 ' + model + ' 的适配器文件放入adapter文件夹')
      return true
    }

    // 获取设备的属性列表
    let viewList = []
    const viewableList = adapter.viewable || []
    viewableList.forEach((item) => {
      viewList.push({
        "name": item.name,
        "unit": item.unit,
        "did": did,
        "siid": item.siid,
        "piid": item.piid,
        "value_map": item.value_map
      })
    })

    let viewmsg = "=== " + devName + " 的状态 ==="
    for (let i = 0; i < viewList.length; i++) {
      const devAtt = await CoreApi.getDevAtt([{
        "did": viewList[i].did,
        "siid": viewList[i].siid,
        "piid": viewList[i].piid
      }], authorize)
      if (devAtt.code != 0) {
        e.reply('设置失败，错误码：' + devAtt.code)
        return true
      }
      let value_next = devAtt.result[0].value

      // 如果适配器定义了数值与文字的对应关系，优先显示文字
      const valueMap = viewList[i].value_map
      if (valueMap && valueMap[value_next] != undefined) {
        value_next = valueMap[value_next]
      } else if (valueMap && valueMap[String(value_next)] != undefined) {
        value_next = valueMap[String(value_next)]
      }

      if (devAtt.result[0].value === true) {
        value_next = '开';
      } else if (devAtt.result[0].value === false) {
        value_next = '关';
      }

      if (value_next == undefined) {
        value_next = '无法获取'
      }

      viewmsg += '\n' + '[' + viewList[i].name + ']：' + value_next + viewList[i].unit
    }
    await e.reply(viewmsg)
    return true
  }
  async devAtt_set(e) {
    const { allow_others_control } = await Config.getConfig();

    if (e.at && !allow_others_control) {
      return e.reply('主人关闭了控制权限，你不允许操作他人的设备');
    }

    const authorize = await CoreApi.getAuthorize(e.at && allow_others_control ? e.at : e.user_id);

    if (!authorize) {
      return e.reply('请先使用 #米家扫码登录 绑定米家账号');
    }
    const devices = await CoreApi.getDevices(authorize)
    if (!devices) {
      return e.reply('获取设备列表失败')
    }

    let devName = e.msg.match(this.rule[1].reg)[1]

    let model = null
    let did = null
    devices.result.list.forEach((item) => {
      if (item.name == devName) {
        model = item.model
        did = item.did
      }
    })

    if (!model) {
      e.reply('未找到设备：' + devName + '请使用命令 [#米家设备] 查看设备列表')
      return true
    }

    // 在适配器文件中查找是否有该设备的适配器
    const adapter = await Adapter.getAdapter(model)
    if (!adapter) {
      e.reply('暂不支持该设备，请将型号为 ' + model + ' 的适配器文件放入adapter文件夹')
      return true
    }

    const propList = adapter.actionable || []
    const actionList = adapter.actions || []

    // 如果没有可调参数，也没有可执行的动作，直接返回
    if (propList.length == 0 && actionList.length == 0) {
      e.reply('该设备没有可调参数')
      return true
    }

    // 给出设备的属性列表
    let keyList = '=== ' + devName + ' 的可调参数 ==='
    propList.forEach((item) => {
      keyList += '\n' + '[' + item.name[0] + ']： ' + item.desc
    })
    // 给出设备可执行的动作
    actionList.forEach((item) => {
      keyList += '\n' + '[' + item.name[0] + ']： ' + item.desc
    })
    keyList += '\n请直接回复要设置的参数即可，如：' + (propList[0] || actionList[0]).name[0]
    await e.reply(keyList)
    // 上一轮操作留下的计时器一并清除，避免它误伤本次操作
    clearTimeout(timeout[e.user_id])
    listen[e.user_id] = {
      "step": 1,
      "authorize": authorize,
      "devName": devName,
      "key": "",
      "adapter": adapter,
      "did": did,
      "siid": null,
      "piid": null,
      "value_regexp": null,
      "value": ""
    }
    const newSession = listen[e.user_id]
    timeout[e.user_id] = setTimeout(() => {
      // 只有当前仍是本次操作时才提示超时
      if (listen[e.user_id] === newSession && newSession.step == 1) {
        listen[e.user_id] = undefined
        e.reply('操作已超时，已取消本次操作')
      }
    }, 60000)
    return true
  }

  async cancel(e) {
    listen[e.user_id] = undefined
    clearTimeout(timeout[e.user_id])
    e.reply('已取消本次操作')
    return true
  }

  async listen(e) {
    if (listen[e.user_id] == undefined) return false
    if (listen[e.user_id].step == 1) {
      // 当前会话，等待设备响应期间可能被新的操作覆盖
      const session = listen[e.user_id]
      let siid = null
      let piid = null
      let value_regexp = null
      const propList = session.adapter.actionable || []
      propList.forEach((item) => {
        if (item.name.includes(e.msg)) {
          siid = item.siid
          piid = item.piid
          value_regexp = item.value_regexp
        }
      })

      // 如果回复的是动作，直接执行，不需要再输入值
      if (!siid) {
        const action = (session.adapter.actions || []).find((item) => item.name.includes(e.msg))
        if (action) {
          clearTimeout(timeout[e.user_id])
          listen[e.user_id] = undefined
          const result = await CoreApi.runAction({
            "did": session.did,
            "siid": action.siid,
            "aiid": action.aiid,
            "in": action.in || []
          }, session.authorize)
          if (!result || result.code != 0) {
            e.reply('执行失败' + (result ? '，错误码：' + result.code : '，请稍后重试'))
          } else {
            e.reply('已在 ' + session.devName + ' 上执行 ' + action.name[0])
          }
          return true
        }
        e.reply('不支持该参数：' + e.msg)
        return true
      }
      e.reply("请输入要设置的参数：\n请直接回复要设定的值即可，如：开")
      listen[e.user_id].step = 2
      listen[e.user_id].siid = siid
      listen[e.user_id].piid = piid
      listen[e.user_id].key = e.msg
      listen[e.user_id].value_regexp = value_regexp
      clearTimeout(timeout[e.user_id])
      timeout[e.user_id] = setTimeout(() => {
        // 只有当前仍是本次操作时才提示超时
        if (listen[e.user_id] === session && session.step == 2) {
          listen[e.user_id] = undefined
          e.reply('操作已超时，已取消本次操作')
        }
      }, 60000)
      return true
    }

    if (listen[e.user_id].step == 2) {
      // 上一次设置还在等待设备响应时，不再接受新的值，避免先后顺序颠倒
      if (listen[e.user_id].pending) {
        e.reply('上一个设置还在处理中，请稍候再试')
        return true
      }

      // 检查值是否符合正则
      if (!eval(listen[e.user_id].value_regexp).test(e.msg)) {
        e.reply('不支持该值：' + e.msg)
        return true
      }

      let value_next = e.msg

      // 如果值为bool型，转换为bool型
      if (e.msg == '开') {
        value_next = true
      } else if (e.msg == '关') {
        value_next = false
      }

      // 如果值为数字型，转换为数字型
      if (!isNaN(e.msg)) {
        value_next = Number(e.msg)
      }
      // 当前会话，等待设备响应期间可能被新的操作覆盖
      const session = listen[e.user_id]
      session.pending = true
      let devAtt
      try {
        devAtt = await CoreApi.setDevAtt([{
          "did": session.did,
          "siid": session.siid,
          "piid": session.piid,
          "value": value_next
        }], session.authorize)
      } finally {
        session.pending = false
      }
      // 如果用户已经开始新的操作，只提示结果，不打断新的操作
      const stillCurrent = listen[e.user_id] === session
      if (!devAtt || devAtt.code != 0) {
        e.reply('设置失败' + (devAtt ? '，错误码：' + devAtt.code : '，请稍后重试'))
        if (stillCurrent) {
          listen[e.user_id] = undefined
          clearTimeout(timeout[e.user_id])
        }
        return true
      }
      e.reply('已将 ' + session.devName + ' 的 ' + session.key + ' 设置为 ' + e.msg)
      if (stillCurrent) {
        listen[e.user_id] = undefined
        clearTimeout(timeout[e.user_id])
      }
      return true
    }
  }
}
