import Section from "../Section"
import CategoryList from "./CategoryList"
import AddCategory from "./AddCategory"
import AddButton from "../AddButton"
import { useState, useEffect } from "react"
import { mutate } from "swr"

type CategoriesProps = {
    refreshAll: () => void;
    currency: string;
}

export default function Categories({refreshAll, currency}: CategoriesProps) {
    const [isOpen, setIsOpen] = useState(false);

    // Force refresh categories cache to get updated data
    useEffect(() => {
        mutate('/categories');
    }, []);

    const close = (): void => {
        setIsOpen(false);
    }

    return (
        <Section label="Categories">
            <CategoryList refreshAll={refreshAll} currency={currency} />
            <AddButton onAdd={() => setIsOpen(true)} label="Add Category"></AddButton>
            <AddCategory refreshAll={refreshAll} close={close} isOpen={isOpen}/>
        </Section>
    )
}