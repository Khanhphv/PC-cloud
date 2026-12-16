#pragma once

#include <QtGlobal>
#include <atomic>

class PilotClock
{
public:
    void configure(qint64 priorDeadline) {
        m_Enabled = true;
        m_Deadline.store(priorDeadline);
    }

    bool enabled() const { return m_Enabled; }
    qint64 deadline() const { return m_Deadline.load(); }

    void confirmDeadline(qint64 end) {
        qint64 unset = 0;
        if (m_Enabled && end > 0)
            m_Deadline.compare_exchange_strong(unset, end);
    }

    bool expired(qint64 now) const {
        const auto end = deadline();
        return end > 0 && now >= end;
    }

private:
    bool m_Enabled = false;
    std::atomic<qint64> m_Deadline{0};
};
