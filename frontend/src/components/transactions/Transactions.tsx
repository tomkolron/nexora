import { TimePeriod } from "@/types"
import Section from "../Section"
import TransactionList from "./TransactionList"
import { useState } from "react"
import { Box } from "@chakra-ui/react"
import SearchBar from '../SearchBar'

type TransactionsProps = {
    selectedPeriod: TimePeriod;
    selectedCategory: string;
    setSelectedCategory: (category: string) => void;
    refreshAll: () => void;
    currency: string;
    filteredTransactionIds?: string[] | null;
    accountsFilter?: string[];
}

export default function Transactions({
    selectedPeriod,
    selectedCategory,
    setSelectedCategory,
    refreshAll,
    currency,
    filteredTransactionIds,
    accountsFilter
}: TransactionsProps) {
    const [searchTerm, setSearchTerm] = useState("");

    return (
        <Section label="Transactions">
            <Box>
                <SearchBar
                    placeholder="Search transactions..."
                    value={searchTerm}
                    onChange={setSearchTerm}
                />
            </Box>
            <TransactionList
                selectedPeriod={selectedPeriod}
                selectedCategory={filteredTransactionIds ? '' : selectedCategory}
                refreshAll={refreshAll}
                currency={currency}
                filteredTransactionIds={filteredTransactionIds}
                searchTerm={searchTerm}
                accountsFilter={accountsFilter}
            />
        </Section>
    )
}
